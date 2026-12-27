#pragma once
// Web console telemetry helpers for HttpServer (`vx serve`):
//   - HardwareMonitor: GPU telemetry via dynamically loaded NVML (Linux; zero link-time CUDA/NVML dependency),
//     plus host RAM, CPU utilization (/proc/stat) and process RSS. Cached briefly so multiple browser tabs
//     polling /api/dashboard never hammer NVML.
//   - LiveRateTracker: derives prefill/decode tok/s and expert-offload bandwidth from engine counters.
//   - RequestRecorder: bounded in-memory ring of recent generation HTTP requests powering `/api/requests`
//     (API Monitor page). Never blocks inference beyond a short mutex section; never touches schedulers.
#include <chrono>
#include <cstdint>
#include <deque>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>

#include <nlohmann/json.hpp>

namespace vx::serve {

class HardwareMonitor {
 public:
  HardwareMonitor() = default;
  ~HardwareMonitor();
  HardwareMonitor(const HardwareMonitor&) = delete;
  HardwareMonitor& operator=(const HardwareMonitor&) = delete;

  nlohmann::json sample();

 private:
  std::mutex mu_;
  void* lib_ = nullptr;
  bool nvml_tried_ = false;
  std::vector<void*> handles_;
  nlohmann::json cached_;
  std::chrono::steady_clock::time_point cached_at_{};
  uint64_t cpu_prev_total_ = 0, cpu_prev_idle_ = 0;
  bool cpu_prev_valid_ = false;
};

class LiveRateTracker {
 public:
  // health: parsed /health JSON; status: parsed /v1/status JSON; slots: parsed /slots array.
  nlohmann::json compute(const nlohmann::json& health, const nlohmann::json& status,
                         const nlohmann::json& slots, bool loading, bool swapping);

 private:
  std::mutex mu_;
  bool have_prev_ = false;
  std::chrono::steady_clock::time_point prev_at_{};
  double prev_decode_ms_ = 0, prev_decode_rows_ = 0, prev_prefill_ms_ = 0, prev_prefill_tokens_ = 0;
  double prev_miss_bytes_ = 0;
  std::unordered_map<int, int64_t> prev_slot_decoded_;
  double decode_tps_ = 0, prefill_tps_ = 0, offload_mbps_ = 0;
};

class RequestRecorder {
 public:
  struct Record {
    std::string id;
    std::string path;
    std::string model;
    bool stream = true;
    double started_at = 0.0;
    std::chrono::steady_clock::time_point start_tp{};
    std::string input;
    bool input_truncated = false;
    std::string response;
    bool response_truncated = false;
    std::string output;
    bool output_truncated = false;
    std::string reasoning;
    bool reasoning_truncated = false;
    nlohmann::json tool_calls;  // array or null
    nlohmann::json usage;       // last seen usage object (with vx telemetry when present)
    nlohmann::json response_format;
    std::string state = "queued";  // queued | reading | generating | completed | error | disconnected
    int http_status = 0;
    double wallclock_s = -1.0;
    double queue_s = -1.0;
    double first_token_s = -1.0;
    nlohmann::json timings;  // prompt_n, prompt_ms, predicted_n, predicted_ms, predicted_per_second, ttft_ms
    std::string error_msg;
    bool saw_done = false;
    bool saw_finish = false;
    std::string finish_reason;
    std::unordered_map<int, nlohmann::json> tc_parts;
    std::string tc_raw;
  };

  struct Trace {
    std::shared_ptr<Record> rec;
  };

  using TracePtr = std::shared_ptr<Trace>;

  explicit RequestRecorder(size_t capacity = 256) : capacity_(capacity ? capacity : 256) {}

  TracePtr begin(const std::string& path, const std::string& fallback_model, bool stream,
                 const std::string& req_body);

  // Feed an already-encoded SSE payload chunk ("data: {...}\n\n..." batches).
  void observe_sse(const TracePtr& tr, const std::string_view batch) const;

  // Finalize non-stream (body JSON) or stream (body empty). Safe to call more than once (last finish wins).
  void finish(const TracePtr& tr, int http_status, bool transport_ok,
              const std::string& nonstream_body) const;

  size_t clear_finished();
  nlohmann::json list_json(bool loaded) const;
  // Returns empty json (null) if id not found.
  nlohmann::json detail_json(const std::string& id) const;

 private:
  mutable std::mutex mu_;
  size_t capacity_;
  uint64_t next_seq_ = 1;
  std::deque<std::shared_ptr<Record>> items_;
};

}  // namespace vx::serve
