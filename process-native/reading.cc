#include "reading.h"
#include <memory>

namespace {
struct Task {
  Reading reading;
  std::string error;
  napi_async_work work{};
  napi_deferred deferred{};
};

void run(napi_env, void *data) {
  auto task = static_cast<Task *>(data);
  try {
    if (task->reading.pid)
      task->reading.services();
    else
      task->reading.checkout();
  } catch (const std::exception &e) {
    task->error = e.what();
  }
}

void deliver(napi_env env, napi_status rc, void *data) {
  std::unique_ptr<Task> task(static_cast<Task *>(data));
  napi_delete_async_work(env, task->work);
  napi_value result, value;
  if (rc != napi_ok || !task->error.empty()) {
    napi_create_string_utf8(env,
                            rc == napi_ok ? task->error.c_str() : "cancelled",
                            NAPI_AUTO_LENGTH, &value);
    napi_create_error(env, nullptr, value, &result);
    napi_reject_deferred(env, task->deferred, result);
    return;
  }
  napi_create_object(env, &result);
  for (auto &[k, v] : task->reading.strings) {
    napi_create_string_utf8(env, v.c_str(), v.size(), &value);
    napi_set_named_property(env, result, k.c_str(), value);
  }
  for (auto &[k, v] : task->reading.numbers) {
    napi_create_int64(env, v, &value);
    napi_set_named_property(env, result, k.c_str(), value);
  }
  napi_resolve_deferred(env, task->deferred, result);
}

template <bool services>
napi_value schedule(napi_env env, napi_callback_info info) {
  try {
    auto task = std::make_unique<Task>();
    napi_value arg, result, name;
    size_t n = 1;
    if (napi_get_cb_info(env, info, &n, &arg, nullptr, nullptr) != napi_ok ||
        n != 1)
      throw std::runtime_error("Expected one argument");
    auto &input = task->reading;
    if constexpr (services) {
      if (napi_get_value_int32(env, arg, &input.pid) != napi_ok ||
          input.pid <= 0)
        throw std::runtime_error("Expected a WebKit helper PID");
    } else {
      size_t len;
      if (napi_get_value_string_utf8(env, arg, nullptr, 0, &len) != napi_ok ||
          !len)
        throw std::runtime_error("Expected checkout path");
      input.path.resize(len);
      if (napi_get_value_string_utf8(env, arg, input.path.data(), len + 1,
                                     &len) != napi_ok)
        throw std::runtime_error("Cannot read checkout path");
    }
    napi_create_string_utf8(env, services ? "WebKit services" : "Git checkout",
                            NAPI_AUTO_LENGTH, &name);
    if (napi_create_promise(env, &task->deferred, &result) != napi_ok ||
        napi_create_async_work(env, nullptr, name, run, deliver, task.get(),
                               &task->work) != napi_ok)
      throw std::runtime_error("Cannot create native read");
    if (napi_queue_async_work(env, task->work) != napi_ok) {
      napi_delete_async_work(env, task->work);
      throw std::runtime_error("Cannot queue native read");
    }
    task.release();
    return result;
  } catch (const std::exception &e) {
    napi_throw_error(env, nullptr, e.what());
    return nullptr;
  }
}
} // namespace

extern "C" napi_value checkout(napi_env env, napi_callback_info call) {
  return schedule<false>(env, call);
}
extern "C" napi_value services(napi_env env, napi_callback_info call) {
  return schedule<true>(env, call);
}
