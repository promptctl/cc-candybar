#include <errno.h>
#include <libproc.h>
#include <node_api.h>
#include <string.h>
#include <sys/resource.h>
#include <unistd.h>

// [LAW:effects-at-boundaries] Only kernel facts cross this boundary. The
// caller decides how to compare a lease or charge an unreadable process.
static napi_value info(napi_env env, napi_callback_info call) {
    napi_value arg, result, parent, start;
    size_t count = 1;
    int32_t pid;
    if (napi_get_cb_info(env, call, &count, &arg, NULL, NULL) != napi_ok ||
        count != 1 || napi_get_value_int32(env, arg, &pid) != napi_ok || pid <= 0) {
        napi_throw_type_error(env, NULL, "Expected a process ID");
        return NULL;
    }
    struct proc_bsdinfo data;
    int size = proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &data, sizeof data);
    if (size != sizeof data) {
        napi_throw_error(env, NULL, size <= 0 ? strerror(errno) : "Incomplete process record");
        return NULL;
    }
    napi_create_object(env, &result);
    napi_create_uint32(env, data.pbi_ppid, &parent);
    napi_create_int64(env, data.pbi_start_tvsec, &start);
    napi_set_named_property(env, result, "parent", parent);
    napi_set_named_property(env, result, "start", start);
    return result;
}

static napi_value footprint(napi_env env, napi_callback_info call) {
    struct rusage_info_v0 usage;
    if (proc_pid_rusage(getpid(), RUSAGE_INFO_V0, (rusage_info_t *)&usage) != 0) {
        napi_throw_error(env, NULL, strerror(errno));
        return NULL;
    }
    napi_value bytes;
    napi_create_int64(env, usage.ri_phys_footprint, &bytes);
    return bytes;
}

NAPI_MODULE_INIT() {
    const napi_property_descriptor properties[] = {
        {.utf8name = "info", .method = info},
        {.utf8name = "footprint", .method = footprint},
    };
    napi_define_properties(env, exports, sizeof properties / sizeof *properties, properties);
    return exports;
}
