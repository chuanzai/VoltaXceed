#include "serve/web_telemetry.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <fstream>
#include <sstream>
#include <thread>
#include <vector>

#if defined(__linux__)
#include <dlfcn.h>
#endif

#include "platform/platform.h"

namespace vx::serve {
namespace {

using Json = nlohmann::json;

constexpr size_t kMaxInputBytes = 64 * 1024;
constexpr size_t kMaxTextBytes = 256 * 1024;
constexpr size_t kMaxResponseBytes = 256 * 1024;

// Append `src` to `dst` up to `limit` bytes without ever splitting a multi-byte UTF-8 sequence.
void append_capped(std::string& dst, const std::string& src, size_t limit, bool& truncated) {
  if (src.empty()) return;
  if (dst.size() >= limit) {
    truncated = true;
    return;
  }
  size_t room = limit - dst.size();
  size_t n = std::min(room, src.size());
  if (n < src.size()) {
    truncated = true;
    // Back off trailing continuation bytes of a cut multi-byte character.
    size_t pos = n;
    while (pos > 0 && (static_cast<unsigned char>(src[pos - 1]) & 0xC0) == 0x80) {
      --pos;
      if (n - pos >= 4) break;
    }
    if (pos < n) {
      const unsigned char lead = static_cast<unsigned char>(src[pos < src.size() ? pos : 0]);
      int need = 1;
      if ((lead & 0xE0) == 0xC0) need = 2;
      else if ((lead & 0xF0) == 0xE0) need = 3;
      else if ((lead & 0xF8) == 0xF0) need = 4;
      if (n - pos < static_cast<size_t>(need)) n = pos;
    }
  }
  dst.append(src, 0, n);
}

std::string last_error_message(const Json& j) {
  if (!j.contains("error") || j["error"].is_null()) return {};
  const Json& e = j["error"];
  if (e.is_string()) return e.get<std::string>();
  if (e.is_object()) return e.value("message", std::string("request failed"));
  return "request failed";
}

double num_or(const Json& j, const char* key, double fallback) {
  if (!j.is_object() || !j.contains(key) || !j[key].is_number()) return fallback;
  return j[key].get<double>();
}

#if defined(__linux__)

struct NvmlApi {
  int (*init)() = nullptr;
  int (*get_count)(unsigned int*) = nullptr;
  int (*get_handle)(unsigned int, void**) = nullptr;
  int (*get_name)(void*, char*, unsigned int) = nullptr;
  int (*get_temp)(void*, int, unsigned int*) = nullptr;
  int (*get_power)(void*, unsigned int*) = nullptr;
  int (*get_power_limit)(void*, unsigned int*) = nullptr;
  int (*get_util)(void*, void*) = nullptr;
  int (*get_mem)(void*, void*) = nullptr;
  int (*get_clock)(void*, int, unsigned int*) = nullptr;
  int (*get_fan)(void*, unsigned int*) = nullptr;
  int (*get_pci)(void*, char*, unsigned int) = nullptr;
  bool ok = false;
};

struct NvmlMem { unsigned long long total = 0, free = 0, used = 0; };
struct NvmlUtil { unsigned int gpu = 0, memory = 0; };

template <typename T>
T sym_or_null(void* h, const char* name) {
  return reinterpret_cast<T>(dlsym(h, name));
}

NvmlApi& nvml_api() {
  static NvmlApi api = []() {
    NvmlApi a;
    void* lib = dlopen("libnvidia-ml.so.1", RTLD_LAZY | RTLD_LOCAL);
    if (!lib) lib = dlopen("libnvidia-ml.so", RTLD_LAZY | RTLD_LOCAL);
    if (!lib) return a;
    a.init = sym_or_null<decltype(a.init)>(lib, "nvmlInit_v2");
    a.get_count = sym_or_null<decltype(a.get_count)>(lib, "nvmlDeviceGetCount_v2");
    a.get_handle = sym_or_null<decltype(a.get_handle)>(lib, "nvmlDeviceGetHandleByIndex_v2");
    a.get_name = sym_or_null<decltype(a.get_name)>(lib, "nvmlDeviceGetName");
    a.get_temp = sym_or_null<decltype(a.get_temp)>(lib, "nvmlDeviceGetTemperature");
    a.get_power = sym_or_null<decltype(a.get_power)>(lib, "nvmlDeviceGetPowerUsage");
    a.get_power_limit = sym_or_null<decltype(a.get_power_limit)>(lib, "nvmlDeviceGetEnforcedPowerLimit");
    a.get_util = sym_or_null<decltype(a.get_util)>(lib, "nvmlDeviceGetUtilizationRates");
    a.get_mem = sym_or_null<decltype(a.get_mem)>(lib, "nvmlDeviceGetMemoryInfo");
    a.get_clock = sym_or_null<decltype(a.get_clock)>(lib, "nvmlDeviceGetClockInfo");
    a.get_fan = sym_or_null<decltype(a.get_fan)>(lib, "nvmlDeviceGetFanSpeed");
    a.get_pci = sym_or_null<decltype(a.get_pci)>(lib, "nvmlDeviceGetPciBusId");
    if (!a.init || !a.get_count || !a.get_handle || !a.get_mem || a.init() != 0) return a;
    a.ok = true;
    // Keep lib open for process lifetime; never nvmlShutdown behind live callers.
    return a;
  }();
  return api;
}

#endif  // defined(__linux__)

Json sample_cpus(double& cpu_util_pct) {
  cpu_util_pct = -1.0;
#if defined(__linux__)
  std::ifstream f("/proc/stat");
  std::string tag;
  uint64_t user = 0, nice = 0, system = 0, idle = 0, iowait = 0, irq = 0, softirq = 0, steal = 0;
  if (f >> tag >> user >> nice >> system >> idle >> iowait >> irq >> softirq >> steal) {
    const uint64_t idle_all = idle + iowait;
    const uint64_t total = user + nice + system + idle_all + irq + softirq + steal;
    return Json{{"total", total}, {"idle", idle_all}};
  }
#endif
  return Json();
}

}  // namespace

HardwareMonitor::~HardwareMonitor() = default;

Json HardwareMonitor::sample() {
  std::lock_guard lk(mu_);
  const auto now = std::chrono::steady_clock::now();
  if (!cached_.is_null() &&
      std::chrono::duration_cast<std::chrono::milliseconds>(now - cached_at_).count() < 500) {
    return cached_;
  }

  Json gpus = Json::array();
#if defined(__linux__)
  NvmlApi& nv = nvml_api();
  if (nv.ok) {
    unsigned int count = 0;
    if (nv.get_count(&count) == 0 && count <= 64) {
      if (handles_.size() != count) {
        handles_.assign(count, nullptr);
        for (unsigned int i = 0; i < count; ++i) nv.get_handle(i, &handles_[i]);
      }
      for (unsigned int i = 0; i < count; ++i) {
        void* h = handles_[i];
        if (!h) continue;
        char name[96] = {0}, pci[32] = {0};
        unsigned int temp = 0, power = 0, plim = 0, fan = 0, clock_sm = 0;
        NvmlMem mem{};
        NvmlUtil util{};
        Json g = {{"index", i}};
        if (nv.get_name && nv.get_name(h, name, sizeof(name)) == 0) g["name"] = std::string(name);
        if (nv.get_pci && nv.get_pci(h, pci, sizeof(pci)) == 0) g["pci_bus_id"] = std::string(pci);
        if (nv.get_temp && nv.get_temp(h, 0, &temp) == 0) g["temp_c"] = temp;
        if (nv.get_power && nv.get_power(h, &power) == 0) g["power_w"] = std::round(power / 100.0) / 10.0;
        if (nv.get_power_limit && nv.get_power_limit(h, &plim) == 0 && plim > 0)
          g["power_limit_w"] = std::round(plim / 100.0) / 10.0;
        if (nv.get_util && nv.get_util(h, &util) == 0) {
          g["util_pct"] = util.gpu;
          g["mem_util_pct"] = util.memory;
        }
        if (nv.get_mem(h, &mem) == 0) {
          g["vram_total_mib"] = static_cast<double>(mem.total) / 1048576.0;
          g["vram_used_mib"] = static_cast<double>(mem.used) / 1048576.0;
          g["vram_pct"] = mem.total ? std::round(1000.0 * mem.used / mem.total) / 10.0 : 0.0;
        }
        if (nv.get_fan && nv.get_fan(h, &fan) == 0) g["fan_pct"] = fan;
        if (nv.get_clock && nv.get_clock(h, 1, &clock_sm) == 0) g["clock_mhz"] = clock_sm;
        gpus.push_back(std::move(g));
      }
    }
  }
#endif

  Json hw;
  hw["gpus"] = std::move(gpus);
  const platform::MemoryInfo mi = platform::memory_info();
  if (mi.total > 0) {
    hw["ram_total_mib"] = static_cast<double>(mi.total) / 1048576.0;
    hw["ram_avail_mib"] = static_cast<double>(mi.available) / 1048576.0;
    if (mi.available <= mi.total)
      hw["ram_used_pct"] = std::round(1000.0 * (mi.total - mi.available) / mi.total) / 10.0;
  }
  const platform::ProcessMemory pm = platform::process_memory();
  if (pm.rss > 0) hw["process_rss_mib"] = std::round(static_cast<double>(pm.rss) / 104857.6) / 10.0;

  double cpu_util = -1.0;
  Json c = sample_cpus(cpu_util);
  if (c.is_object() && c.contains("total")) {
    const uint64_t tot = c.value("total", uint64_t{0});
    const uint64_t idle_v = c.value("idle", uint64_t{0});
    if (cpu_prev_valid_ && tot > cpu_prev_total_) {
      const uint64_t dt = tot - cpu_prev_total_;
      const uint64_t didle = idle_v >= cpu_prev_idle_ ? idle_v - cpu_prev_idle_ : 0;
      if (dt > didle)
        hw["cpu_util_pct"] = std::round(1000.0 * static_cast<double>(dt - didle) / dt) / 10.0;
    }
    cpu_prev_total_ = tot;
    cpu_prev_idle_ = idle_v;
    cpu_prev_valid_ = true;
  }
  hw["cpu_cores"] = static_cast<int>(std::max(1u, std::thread::hardware_concurrency()));

  cached_ = std::move(hw);
  cached_at_ = now;
  return cached_;
}

Json LiveRateTracker::compute(const Json& health, const Json& status, const Json& slots,
                              bool loading, bool swapping) {
  std::lock_guard lk(mu_);
  const Json eng = status.value("engine", Json::object());
  const Json sched = status.value("scheduler", Json::object());
  const Json backend = status.value("backend", Json::object());

  const double decode_ms = num_or(eng, "decode_ms", 0);
  const double decode_rows = num_or(eng, "decode_rows", 0);
  const double prefill_ms = num_or(eng, "prefill_ms", 0);
  const double prefill_tokens = num_or(eng, "prefill_tokens", 0);
  const double miss_bytes = num_or(eng, "miss_bytes", 0);

  const auto now = std::chrono::steady_clock::now();
  int active = health.is_object() ? static_cast<int>(num_or(health, "active_slots", 0)) : 0;
  int queued = sched.is_object() ? static_cast<int>(num_or(sched, "queued", 0)) : 0;
  bool sleeping = false;
  if (status.contains("requests") && status["requests"].is_object())
    sleeping = status["requests"].value("sleeping", false);
  if (status.contains("engine_detail") && status["engine_detail"].is_object() &&
      status["engine_detail"].value("sleeping", false))
    sleeping = true;

  // Live prefill progress from active prefill rows (requests.requests: {state, prompt, fed, generated}).
  double prompt_progress = -1.0;
  int n_prefilling = 0;
  if (status.contains("requests") && status["requests"].is_object() &&
      status["requests"].contains("requests") && status["requests"]["requests"].is_array()) {
    double fed_sum = 0, prompt_sum = 0;
    for (const auto& r : status["requests"]["requests"]) {
      const std::string st = r.value("state", std::string());
      if (st == "prefill") {
        ++n_prefilling;
        fed_sum += num_or(r, "fed", 0);
        prompt_sum += num_or(r, "prompt", 0);
      } else if (st == "decode" || st == "queued") {
        if (st == "queued") ++queued;
      }
    }
    if (n_prefilling > 0 && prompt_sum > 0) prompt_progress = std::min(100.0, 100.0 * fed_sum / prompt_sum);
  }
  // Keep scheduler's authoritative active/queued numbers (dedup queued).
  if (sched.is_object()) queued = std::max(queued, static_cast<int>(num_or(sched, "queued", 0)));

  // Per-slot n_decoded deltas capture actual emitted tokens (including speculative tokens).
  std::unordered_map<int, int64_t> slot_decoded_now;
  int64_t slot_decoded_delta = 0;
  bool slot_counters_ok = slots.is_array() && !slots.empty();
  if (slot_counters_ok) {
    for (const auto& s : slots) {
      if (!s.is_object()) continue;
      const int sid = static_cast<int>(num_or(s, "id", -1));
      const int64_t nd = static_cast<int64_t>(num_or(s, "n_decoded", 0));
      slot_decoded_now[sid] = nd;
      if (have_prev_) {
        auto it = prev_slot_decoded_.find(sid);
        if (it != prev_slot_decoded_.end() && nd >= it->second) slot_decoded_delta += (nd - it->second);
      }
    }
  }

  if (have_prev_) {
    const double dt = std::chrono::duration<double>(now - prev_at_).count();
    if (dt >= 0.2 && dt < 30.0) {
      double inst_dec = 0.0;
      if (slot_counters_ok && slot_decoded_delta > 0) inst_dec = static_cast<double>(slot_decoded_delta) / dt;
      double inst_pref = 0.0;
      if (prefill_tokens >= prev_prefill_tokens_ && dt > 0)
        inst_pref = (prefill_tokens - prev_prefill_tokens_) / dt;

      double inst_bw = 0.0;
      if (miss_bytes >= prev_miss_bytes_ && dt > 0)
        inst_bw = (miss_bytes - prev_miss_bytes_) / dt / (1024.0 * 1024.0);

      if (slot_counters_ok) decode_tps_ = decode_tps_ * 0.35 + inst_dec * 0.65;
      if (inst_dec <= 0.0 && active == 0) decode_tps_ = 0.0;
      if (inst_pref <= 0.0 && n_prefilling == 0) prefill_tps_ = 0.0;
      else prefill_tps_ = prefill_tps_ * 0.35 + inst_pref * 0.65;
      offload_mbps_ = offload_mbps_ * 0.5 + inst_bw * 0.5;
    }
  }
  have_prev_ = true;
  prev_at_ = now;
  prev_slot_decoded_ = std::move(slot_decoded_now);
  prev_decode_ms_ = decode_ms;
  prev_decode_rows_ = decode_rows;
  prev_prefill_ms_ = prefill_ms;
  prev_prefill_tokens_ = prefill_tokens;
  prev_miss_bytes_ = miss_bytes;

  std::string state = "idle";
  const bool loaded = health.value("loaded", false);
  if (loading || swapping) state = "loading";
  else if (sleeping) state = "sleeping";
  else if (!loaded) state = "unloaded";
  else if (n_prefilling > 0) state = "reading";
  else if (active > 0 && queued > 0) state = "generating";
  else if (active > 0) state = "generating";
  else if (queued > 0) state = "queued";

  Json live = {
      {"state", state},
      {"active", active},
      {"queued", queued},
      {"prefilling", n_prefilling},
      {"decode_tps", std::round(decode_tps_ * 10.0) / 10.0},
      {"prefill_tps", std::round(prefill_tps_ * 10.0) / 10.0},
      {"offload_mbps", std::round(offload_mbps_ * 10.0) / 10.0},
      {"kv_used_pct", health.is_object() ? num_or(health, "kv_used_pct", 0) : 0},
      {"offloading", backend.value("offloading", false)},
      {"expert_residency", num_or(backend, "expert_residency", 1.0)},
  };
  if (prompt_progress >= 0.0) live["prompt_progress"] = std::round(prompt_progress * 10.0) / 10.0;
  return live;
}

RequestRecorder::TracePtr RequestRecorder::begin(const std::string& path,
                                                const std::string& fallback_model, bool stream,
                                                const std::string& req_body) {
  auto r = std::make_shared<Record>();
  r->start_tp = std::chrono::steady_clock::now();
  r->started_at = std::chrono::duration<double>(
                      std::chrono::system_clock::now().time_since_epoch()).count();
  r->path = path;
  r->stream = stream;
  r->state = "reading";
  r->model = fallback_model;
  r->tool_calls = nullptr;
  r->usage = nullptr;
  r->timings = Json::object();
  r->response_format = nullptr;

  try {
    const Json j = Json::parse(req_body);
    if (j.is_object()) {
      if (j.contains("model") && j["model"].is_string()) r->model = j["model"].get<std::string>();
      if (j.contains("response_format")) r->response_format = j["response_format"];
      if (stream && j.contains("stream") && j["stream"].is_boolean()) r->stream = j["stream"].get<bool>();
    }
  } catch (...) {
  }
  append_capped(r->input, req_body, kMaxInputBytes, r->input_truncated);

  auto tr = std::make_shared<Trace>();
  tr->rec = r;
  {
    std::lock_guard lk(mu_);
    r->id = std::to_string(next_seq_++);
    items_.push_back(r);
    while (items_.size() > capacity_) items_.pop_front();
  }
  return tr;
}

void RequestRecorder::observe_sse(const TracePtr& tr, const std::string_view batch) const {
  if (!tr || !tr->rec) return;
  auto& r = *tr->rec;
  std::lock_guard lk(mu_);
  if (r.state == "completed" || r.state == "error" || r.state == "disconnected") return;

  size_t pos = 0;
  while (pos < batch.size()) {
    size_t eol = batch.find('\n', pos);
    if (eol == std::string_view::npos) eol = batch.size();
    std::string_view line = batch.substr(pos, eol - pos);
    pos = eol + 1;
    if (!line.empty() && line.back() == '\r') line.remove_suffix(1);
    if (line.size() < 6 || line.substr(0, 5) != "data:") continue;
    line.remove_prefix(5);
    while (!line.empty() && line.front() == ' ') line.remove_prefix(1);
    if (line == "[DONE]") {
      r.saw_done = true;
      continue;
    }
    const Json ev = Json::parse(line.begin(), line.end(), nullptr, false);
    if (ev.is_discarded() || !ev.is_object()) continue;

    const std::string em = last_error_message(ev);
    if (!em.empty()) r.error_msg = em;
    if (ev.contains("usage") && ev["usage"].is_object()) r.usage = ev["usage"];
    if (!ev.contains("choices") || !ev["choices"].is_array() || ev["choices"].empty()) continue;
    const Json& ch = ev["choices"][0];
    if (!ch.is_object()) continue;
    if (ch.contains("finish_reason") && !ch["finish_reason"].is_null()) {
      r.saw_finish = true;
      if (ch["finish_reason"].is_string()) r.finish_reason = ch["finish_reason"].get<std::string>();
    }
    if (!ch.contains("delta") || !ch["delta"].is_object()) continue;
    const Json& d = ch["delta"];

    bool got_piece = false;
    if (d.contains("reasoning_content") && d["reasoning_content"].is_string()) {
      const std::string s = d["reasoning_content"].get<std::string>();
      if (!s.empty()) {
        append_capped(r.reasoning, s, kMaxTextBytes, r.reasoning_truncated);
        got_piece = true;
      }
    }
    if (d.contains("content") && d["content"].is_string()) {
      const std::string s = d["content"].get<std::string>();
      if (!s.empty()) {
        append_capped(r.output, s, kMaxTextBytes, r.output_truncated);
        got_piece = true;
      }
    }
    if (d.contains("tool_calls") && d["tool_calls"].is_array()) {
      for (const auto& tc : d["tool_calls"]) {
        if (!tc.is_object()) continue;
        const int idx = static_cast<int>(num_or(tc, "index", 0));
        Json& dst = r.tc_parts[idx];
        if (dst.is_null()) dst = Json{{"index", idx}, {"type", "function"}, {"function", Json::object({{"name", ""}, {"arguments", ""}})}};
        if (tc.contains("id") && tc["id"].is_string() && !tc["id"].get<std::string>().empty())
          dst["id"] = tc["id"];
        if (tc.contains("type") && tc["type"].is_string()) dst["type"] = tc["type"];
        if (tc.contains("function") && tc["function"].is_object()) {
          const Json& f = tc["function"];
          if (!dst.contains("function") || !dst["function"].is_object())
            dst["function"] = Json{{"name", ""}, {"arguments", ""}};
          if (f.contains("name") && f["name"].is_string())
            dst["function"]["name"] = dst["function"].value("name", std::string()) + f["name"].get<std::string>();
          if (f.contains("arguments") && f["arguments"].is_string())
            dst["function"]["arguments"] =
                dst["function"].value("arguments", std::string()) + f["arguments"].get<std::string>();
        }
      }
      got_piece = true;
    }
    if (got_piece) {
      const double elapsed = std::chrono::duration<double>(std::chrono::steady_clock::now() - r.start_tp).count();
      if (r.first_token_s < 0.0) {
        r.first_token_s = elapsed;
        // Approximate queue time when not supplied by usage.vx: prefill start happens right after queue.
      }
      r.state = "generating";
    }
  }
}

void RequestRecorder::finish(const TracePtr& tr, int http_status, bool transport_ok,
                             const std::string& nonstream_body) const {
  if (!tr || !tr->rec) return;
  auto& r = *tr->rec;
  std::lock_guard lk(mu_);

  const double wall = std::chrono::duration<double>(std::chrono::steady_clock::now() - r.start_tp).count();
  r.http_status = http_status;
  if (r.wallclock_s < 0.0) r.wallclock_s = wall;

  Json body_json;
  if (!nonstream_body.empty()) {
    body_json = Json::parse(nonstream_body, nullptr, false);
    std::string body_str = nonstream_body;
    append_capped(r.response, body_str, kMaxResponseBytes, r.response_truncated);
    if (body_json.is_object()) {
      const std::string em = last_error_message(body_json);
      if (!em.empty()) r.error_msg = em;
      if (body_json.contains("usage") && body_json["usage"].is_object()) r.usage = body_json["usage"];
      if (body_json.contains("choices") && body_json["choices"].is_array() && !body_json["choices"].empty()) {
        const Json& ch = body_json["choices"][0];
        if (ch.contains("message") && ch["message"].is_object()) {
          const Json& m = ch["message"];
          if (m.contains("content") && m["content"].is_string()) {
            r.output.clear();
            r.output_truncated = false;
            append_capped(r.output, m["content"].get<std::string>(), kMaxTextBytes, r.output_truncated);
          }
          if (m.contains("reasoning_content") && m["reasoning_content"].is_string()) {
            r.reasoning.clear();
            r.reasoning_truncated = false;
            append_capped(r.reasoning, m["reasoning_content"].get<std::string>(), kMaxTextBytes, r.reasoning_truncated);
          }
          if (m.contains("tool_calls") && m["tool_calls"].is_array()) r.tool_calls = m["tool_calls"];
        } else if (ch.contains("text") && ch["text"].is_string()) {
          r.output.clear();
          r.output_truncated = false;
          append_capped(r.output, ch["text"].get<std::string>(), kMaxTextBytes, r.output_truncated);
        }
        if (ch.contains("finish_reason") && ch["finish_reason"].is_string()) {
          r.finish_reason = ch["finish_reason"].get<std::string>();
          r.saw_finish = true;
        }
      }
    }
  }

  if (!r.tc_parts.empty() && !r.tool_calls.is_array()) {
    Json arr = Json::array();
    for (auto& [idx, part] : r.tc_parts) arr.push_back(part);
    r.tool_calls = std::move(arr);
  }

  Json tj = Json::object();
  double prompt_n = -1, completion_n = -1, ttft_ms = -1, total_ms = -1, pred_ms = -1, pred_tps = -1, cached_n = -1;
  if (r.usage.is_object()) {
    prompt_n = num_or(r.usage, "prompt_tokens", -1);
    completion_n = num_or(r.usage, "completion_tokens", -1);
    if (prompt_n < 0) prompt_n = num_or(r.usage, "input_tokens", -1);
    if (completion_n < 0) completion_n = num_or(r.usage, "output_tokens", -1);
    if (r.usage.contains("prompt_tokens_details") && r.usage["prompt_tokens_details"].is_object())
      cached_n = num_or(r.usage["prompt_tokens_details"], "cached_tokens", -1);
    if (r.usage.contains("vx") && r.usage["vx"].is_object()) {
      const Json& vx = r.usage["vx"];
      ttft_ms = num_or(vx, "ttft_ms", -1);
      total_ms = num_or(vx, "total_ms", -1);
      pred_tps = num_or(vx, "decode_tok_s", -1);
      const double qms = num_or(vx, "queue_ms", -1);
      if (qms >= 0) r.queue_s = qms / 1000.0;
    }
  }
  if (ttft_ms < 0 && r.first_token_s >= 0) ttft_ms = r.first_token_s * 1000.0;
  if (total_ms < 0) total_ms = r.wallclock_s * 1000.0;
  if (pred_ms < 0 && ttft_ms >= 0 && total_ms >= ttft_ms) pred_ms = total_ms - ttft_ms;
  if (pred_tps < 0 && completion_n >= 2 && pred_ms > 0) pred_tps = (completion_n - 1) / (pred_ms / 1000.0);

  if (prompt_n >= 0) tj["prompt_n"] = static_cast<int64_t>(prompt_n);
  if (cached_n >= 0) tj["cached_n"] = static_cast<int64_t>(cached_n);
  if (completion_n >= 0) tj["predicted_n"] = static_cast<int64_t>(completion_n);
  if (ttft_ms >= 0) tj["ttft_ms"] = std::round(ttft_ms * 10.0) / 10.0;
  if (pred_ms >= 0) tj["predicted_ms"] = std::round(pred_ms * 10.0) / 10.0;
  if (pred_tps >= 0) tj["predicted_per_second"] = std::round(pred_tps * 100.0) / 100.0;
  r.timings = std::move(tj);

  if (http_status >= 400 || !r.error_msg.empty()) {
    r.state = "error";
  } else if (r.finish_reason == "cancelled" || r.finish_reason == "cancel") {
    r.state = "disconnected";
  } else if (r.stream) {
    r.state = (r.saw_done || r.saw_finish) && transport_ok ? "completed" : "disconnected";
  } else {
    r.state = transport_ok && http_status == 200 ? "completed" : "disconnected";
  }
}

size_t RequestRecorder::clear_finished() {
  std::lock_guard lk(mu_);
  const size_t before = items_.size();
  items_.erase(std::remove_if(items_.begin(), items_.end(), [](const auto& r) {
                 return r->state == "completed" || r->state == "error" || r->state == "disconnected";
               }),
               items_.end());
  return before - items_.size();
}

Json RequestRecorder::list_json(bool loaded) const {
  std::lock_guard lk(mu_);
  Json arr = Json::array();
  for (auto it = items_.rbegin(); it != items_.rend(); ++it) {
    const auto& r = **it;
    Json item = {
        {"id", r.id},
        {"path", r.path},
        {"model", r.model},
        {"stream", r.stream},
        {"started_at", r.started_at},
        {"state", r.state},
        {"http_status", r.http_status},
        {"wallclock_s", r.wallclock_s >= 0 ? r.wallclock_s
                                         : std::chrono::duration<double>(std::chrono::steady_clock::now() - r.start_tp).count()},
        {"queue_s", r.queue_s},
        {"first_token_s", r.first_token_s},
        {"usage", r.usage},
        {"timings", r.timings},
    };
    if (!r.error_msg.empty()) item["error"] = Json{{"message", r.error_msg}};
    arr.push_back(std::move(item));
  }
  return Json{{"requests", std::move(arr)}, {"loaded", loaded}};
}

Json RequestRecorder::detail_json(const std::string& id) const {
  std::lock_guard lk(mu_);
  for (auto it = items_.rbegin(); it != items_.rend(); ++it) {
    const auto& r = **it;
    if (r.id != id) continue;
    Json out = {
        {"id", r.id},
        {"path", r.path},
        {"model", r.model},
        {"stream", r.stream},
        {"started_at", r.started_at},
        {"state", r.state},
        {"http_status", r.http_status},
        {"wallclock_s", r.wallclock_s >= 0 ? r.wallclock_s
                                         : std::chrono::duration<double>(std::chrono::steady_clock::now() - r.start_tp).count()},
        {"queue_s", r.queue_s},
        {"first_token_s", r.first_token_s},
        {"load_s", nullptr},
        {"input_truncated", r.input_truncated},
        {"output_truncated", r.output_truncated},
        {"reasoning_truncated", r.reasoning_truncated},
        {"response_truncated", r.response_truncated},
        {"output", r.output},
        {"reasoning", r.reasoning},
        {"response", r.response},
        {"usage", r.usage},
        {"timings", r.timings},
    };
    if (r.tool_calls.is_array()) out["tool_calls"] = r.tool_calls;
    if (!r.response_format.is_null() && !r.response_format.is_discarded()) out["response_format"] = r.response_format;
    if (!r.error_msg.empty()) out["error"] = Json{{"message", r.error_msg}};
    // Parse input into structured JSON when possible (monitor.js formats objects itself).
    const Json inp = Json::parse(r.input, nullptr, false);
    out["input"] = (!inp.is_discarded() && (inp.is_object() || inp.is_array())) ? inp : Json(r.input);
    return out;
  }
  return Json();
}

}  // namespace vx::serve
