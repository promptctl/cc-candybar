#include <errno.h>
#include <libproc.h>
#include <node_api.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/sysctl.h>
#include <sys/resource.h>
#include <unistd.h>

napi_value checkout(napi_env, napi_callback_info);
napi_value services(napi_env, napi_callback_info);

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
    // [LAW:one-source-of-truth] The kernel's process table, as ps and the
    // terminal read see it: readable for every user's process, where
    // proc_pidinfo refuses another user's. A pid with no process reads empty.
    int mib[] = { CTL_KERN, KERN_PROC, KERN_PROC_PID, pid };
    struct kinfo_proc data;
    size_t size = sizeof data;
    if (sysctl(mib, 4, &data, &size, NULL, 0) < 0) {
        napi_throw_error(env, NULL, strerror(errno));
        return NULL;
    }
    if (size == 0) {
        napi_throw_error(env, "ESRCH", strerror(ESRCH));
        return NULL;
    }
    if (size != sizeof data) {
        napi_throw_error(env, NULL, "Incomplete process record");
        return NULL;
    }
    napi_create_object(env, &result);
    napi_create_uint32(env, data.kp_eproc.e_ppid, &parent);
    napi_create_int64(env, data.kp_proc.p_starttime.tv_sec, &start);
    napi_set_named_property(env, result, "parent", parent);
    napi_set_named_property(env, result, "start", start);
    return result;
}

// [LAW:one-source-of-truth] The terminal a process writes to: the device of
// its controlling terminal, as /dev/<name>, or null for a process with none.
// The window helper finds the terminal tab holding it by this path.
static napi_value tty(napi_env env, napi_callback_info call) {
    napi_value arg, result;
    size_t count = 1;
    int32_t pid;
    if (napi_get_cb_info(env, call, &count, &arg, NULL, NULL) != napi_ok ||
        count != 1 || napi_get_value_int32(env, arg, &pid) != napi_ok || pid <= 0) {
        napi_throw_type_error(env, NULL, "Expected a process ID");
        return NULL;
    }
    int mib[] = { CTL_KERN, KERN_PROC, KERN_PROC_PID, pid };
    struct kinfo_proc data;
    size_t size = sizeof data;
    if (sysctl(mib, 4, &data, &size, NULL, 0) < 0) {
        napi_throw_error(env, NULL, strerror(errno));
        return NULL;
    }
    if (size == 0) {
        napi_throw_error(env, "ESRCH", strerror(ESRCH));
        return NULL;
    }
    if (size != sizeof data) {
        napi_throw_error(env, NULL, "Incomplete process record");
        return NULL;
    }
    dev_t device = data.kp_eproc.e_tdev;
    if (device == NODEV) {
        napi_get_null(env, &result);
        return result;
    }
    // [LAW:parse-dont-validate] A process with a terminal whose device has no
    // name is a failed lookup, not a process without a terminal.
    char name[64];
    if (devname_r(device, S_IFCHR, name, sizeof name) == NULL) {
        napi_throw_error(env, NULL, "The process's terminal device has no name in /dev");
        return NULL;
    }
    char path[72];
    snprintf(path, sizeof path, "/dev/%s", name);
    napi_create_string_utf8(env, path, NAPI_AUTO_LENGTH, &result);
    return result;
}

static napi_value footprint(napi_env env, napi_callback_info call) {
    napi_value arg;
    size_t count = 1;
    int32_t pid = getpid();
    if (napi_get_cb_info(env, call, &count, &arg, NULL, NULL) != napi_ok ||
        (count && (napi_get_value_int32(env, arg, &pid) != napi_ok || pid <= 0))) {
        napi_throw_type_error(env, NULL, "Expected a process ID");
        return NULL;
    }
    struct rusage_info_v0 usage;
    if (proc_pid_rusage(pid, RUSAGE_INFO_V0, (rusage_info_t *)&usage) != 0) {
        napi_throw_error(env, NULL, strerror(errno));
        return NULL;
    }
    napi_value bytes;
    napi_create_int64(env, usage.ri_phys_footprint, &bytes);
    return bytes;
}

static void pid_field(napi_env env, napi_value row, const char *name, pid_t pid) {
    napi_value value;
    napi_create_int32(env, pid, &value);
    napi_set_named_property(env, row, name, value);
}

// [LAW:effects-at-boundaries] One terminal's process groups and parents
// from the same kernel snapshot. A partial read cannot establish ownership.
static napi_value terminal(napi_env env, napi_callback_info call) {
    napi_value args[2], rows;
    size_t count = 2;
    int32_t device, capacity;
    if (napi_get_cb_info(env, call, &count, args, NULL, NULL) != napi_ok ||
        count != 2 || napi_get_value_int32(env, args[0], &device) != napi_ok ||
        napi_get_value_int32(env, args[1], &capacity) != napi_ok || capacity <= 0) {
        napi_throw_type_error(env, NULL, "Expected a terminal device and process limit");
        return NULL;
    }
    int mib[] = { CTL_KERN, KERN_PROC, KERN_PROC_TTY, device };
    size_t size = sizeof(struct kinfo_proc) * capacity;
    struct kinfo_proc *table = malloc(size);
    if (!table) {
        napi_throw_error(env, NULL, "Cannot allocate terminal process table");
        return NULL;
    }
    if (sysctl(mib, 4, table, &size, NULL, 0) < 0) {
        int saved = errno;
        free(table);
        napi_throw_error(env, NULL, strerror(saved));
        return NULL;
    }
    count = size / sizeof(*table);
    napi_create_array_with_length(env, count, &rows);
    for (size_t i = 0; i < count; ++i) {
        const struct kinfo_proc *entry = &table[i];
        napi_value row;
        napi_create_object(env, &row);
        pid_field(env, row, "pid", entry->kp_proc.p_pid);
        pid_field(env, row, "parent", entry->kp_eproc.e_ppid);
        pid_field(env, row, "group", entry->kp_eproc.e_pgid);
        pid_field(env, row, "foreground", entry->kp_eproc.e_tpgid);
        napi_set_element(env, rows, i, row);
    }
    free(table);
    return rows;
}

NAPI_MODULE_INIT() {
    const napi_property_descriptor properties[] = {
        {.utf8name = "info", .method = info},
        {.utf8name = "terminal", .method = terminal},
        {.utf8name = "tty", .method = tty},
        {.utf8name = "footprint", .method = footprint},
        {.utf8name = "checkout", .method = checkout},
        {.utf8name = "services", .method = services},
    };
    napi_define_properties(env, exports, sizeof properties / sizeof *properties, properties);
    return exports;
}
