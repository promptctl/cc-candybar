#include "reading.h"
#include <cstring>
#include <dlfcn.h>
#include <libproc.h>
#include <sys/resource.h>
#include <unistd.h>
#include <xpc/xpc.h>

// [LAW:effects-at-boundaries] launchd parents all these processes. Only
// the extension host identifies which WebKit helper owns a given service.
// Resolve the private lookup at runtime so an OS without it can still use
// the daemon's launchctl domain reader.
void Reading::services() {
  using Properties = xpc_object_t (*)(pid_t);
  auto properties = reinterpret_cast<Properties>(
      dlsym(RTLD_DEFAULT, "launch_copy_properties_for_pid_4assertiond"));
  if (!properties)
    throw std::runtime_error("No extension host lookup");

  int bytes = proc_listpids(PROC_UID_ONLY, geteuid(), nullptr, 0);
  if (bytes <= 0)
    throw std::runtime_error("Cannot size process list");
  std::vector<pid_t> pids(bytes / sizeof(pid_t) + 64);
  int capacity = static_cast<int>(pids.size() * sizeof(pid_t));
  bytes = proc_listpids(PROC_UID_ONLY, geteuid(), pids.data(), capacity);
  if (bytes <= 0 || bytes >= capacity)
    throw std::runtime_error("Incomplete process list");
  pids.resize(bytes / sizeof(pid_t));
  for (auto candidate : pids) {
    char name[256];
    if (proc_name(candidate, name, sizeof name) <= 0 ||
        strncmp(name, "com.apple.WebKit.", 17))
      continue;

    auto service = properties(candidate);
    if (!service) {
      if (proc_name(candidate, name, sizeof name) <= 0)
        continue;
      throw std::runtime_error("Unavailable WebKit service identity");
    }
    auto host = xpc_dictionary_get_int64(service, "XPCExtensionHostPID");
    auto process = xpc_dictionary_get_int64(service, "XPCExtensionPID");
    auto bundle =
        xpc_dictionary_get_string(service, "XPCExtensionBundleIdentifier");
    std::string identifier = bundle ? bundle : "";
    xpc_release(service);
    if (host <= 0 || process != candidate || identifier.empty())
      throw std::runtime_error("Incomplete WebKit service identity");
    if (host != pid)
      continue;
    struct rusage_info_v0 usage;
    if (proc_pid_rusage(candidate, RUSAGE_INFO_V0, (rusage_info_t *)&usage))
      throw std::runtime_error("WebKit service exited during lookup");
    auto key = identifier + "." + std::to_string(usage.ri_proc_start_abstime);
    number(key.c_str(), candidate);
  }
}
