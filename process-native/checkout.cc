#include "reading.h"
#include <cstring>
#include <git2.h>
#include <memory>
#include <stdexcept>
#include <string>
#include <utility>

// [LAW:effects-at-boundaries] Every successful libgit2 allocation has one
// owner.
template <class T, auto release, class F, class... Args>
std::unique_ptr<T, decltype(release)> get(const char *op, F call, Args... xs) {
  T *value = nullptr;
  int rc = call(&value, xs...);
  if (rc < 0)
    throw std::runtime_error(std::string(op) + " " + std::to_string(rc));
  return {value, release};
}
void Reading::checkout() {
  // [LAW:effects-at-boundaries] Load once on the native queue, never at
  // daemon startup. No repository handle survives its own read.
  static const int initialized = git_libgit2_init();
  if (initialized < 0)
    throw std::runtime_error("libgit2 init");
  auto repo = get<git_repository, git_repository_free>(
      "open", git_repository_open_ext, path.c_str(),
      GIT_REPOSITORY_OPEN_NO_SEARCH, nullptr);
  auto cfg = get<git_config, git_config_free>(
      "config", git_repository_config_snapshot, repo.get());
  auto opts = git_status_options{};
  git_status_options_init(&opts, GIT_STATUS_OPTIONS_VERSION);
  // Never set UPDATE_INDEX. A statusline reader must not compete for
  // index.lock.
  opts.flags = GIT_STATUS_OPT_INCLUDE_UNTRACKED;
  int renames = 1;
  if (git_config_get_bool(&renames, cfg.get(), "status.renames") ==
      GIT_ENOTFOUND)
    git_config_get_bool(&renames, cfg.get(), "diff.renames");
  if (renames)
    opts.flags |= GIT_STATUS_OPT_RENAMES_HEAD_TO_INDEX;
  const char *untracked = nullptr;
  int show =
      git_config_get_string(&untracked, cfg.get(), "status.showuntrackedfiles");
  if (show != GIT_ENOTFOUND) {
    if (show < 0)
      throw std::runtime_error("untracked setting");
    if (!untracked)
      throw std::runtime_error("empty untracked setting");
    if (!strcasecmp(untracked, "all"))
      opts.flags |= GIT_STATUS_OPT_RECURSE_UNTRACKED_DIRS;
    else if (!strcasecmp(untracked, "no"))
      opts.flags &= ~GIT_STATUS_OPT_INCLUDE_UNTRACKED;
    else if (strcasecmp(untracked, "normal"))
      throw std::runtime_error("invalid untracked setting");
  }
  auto list = get<git_status_list, git_status_list_free>(
      "status", git_status_list_new, repo.get(), &opts);
  int staged = 0, unstaged = 0, unknown = 0, conflicts = 0;
  for (size_t i = 0; i < git_status_list_entrycount(list.get()); i++) {
    unsigned flags = git_status_byindex(list.get(), i)->status;
    if (flags & GIT_STATUS_CONFLICTED) {
      conflicts++;
      continue;
    }
    if (flags & GIT_STATUS_WT_NEW)
      unknown++;
    if (flags & (GIT_STATUS_INDEX_NEW | GIT_STATUS_INDEX_MODIFIED |
                 GIT_STATUS_INDEX_DELETED | GIT_STATUS_INDEX_RENAMED |
                 GIT_STATUS_INDEX_TYPECHANGE))
      staged++;
    if (flags & (GIT_STATUS_WT_MODIFIED | GIT_STATUS_WT_DELETED |
                 GIT_STATUS_WT_RENAMED | GIT_STATUS_WT_TYPECHANGE))
      unstaged++;
  }
  number("staged", staged);
  number("unstaged", unstaged);
  number("untracked", unknown);
  number("conflicts", conflicts);
  if (git_repository_head_unborn(repo.get()) == 1) {
    auto head = get<git_reference, git_reference_free>(
        "unborn", git_reference_lookup, repo.get(), "HEAD");
    const char *ref = git_reference_symbolic_target(head.get());
    if (!ref || std::strncmp(ref, "refs/heads/", 11) != 0)
      throw std::runtime_error("unborn head");
    text("branch", ref + 11);
  } else {
    auto head = get<git_reference, git_reference_free>(
        "head", git_repository_head, repo.get());
    const auto *oid = git_reference_target(head.get());
    if (!oid)
      throw std::runtime_error("head target");
    text("oid", git_oid_tostr_s(oid));
    const bool branch = git_reference_is_branch(head.get()) != 0;
    text("branch", branch ? git_reference_shorthand(head.get()) : "detached");
    if (branch) {
      // A gh checkout can track refs/pull/N/head under an unrelated local
      // branch name. Preserve the actual source before resolving its ref.
      git_buf merge = GIT_BUF_INIT;
      const int merged = git_branch_upstream_merge(
          &merge, repo.get(), git_reference_name(head.get()));
      if (merged == 0)
        text("mergeRef", merge.ptr);
      git_buf_dispose(&merge);
      if (merged < 0 && merged != GIT_ENOTFOUND)
        throw std::runtime_error("branch merge ref");

      git_reference *up = nullptr;
      int rc = git_branch_upstream(&up, head.get());
      if (rc == GIT_ENOTFOUND) {
        // [LAW:types-are-the-program] A configured upstream can outlive the
        // tracking ref.
        git_buf name = GIT_BUF_INIT;
        const int lookup = git_branch_upstream_name(
            &name, repo.get(), git_reference_name(head.get()));
        if (lookup == 0) {
          const char *full = name.ptr;
          if (std::strncmp(full, "refs/remotes/", 13) == 0)
            full += 13;
          else if (std::strncmp(full, "refs/heads/", 11) == 0)
            full += 11;
          text("upstream", full);
        }
        git_buf_dispose(&name);
        if (lookup < 0 && lookup != GIT_ENOTFOUND)
          throw std::runtime_error("configured upstream");
      } else {
        if (rc < 0)
          throw std::runtime_error("upstream");
        std::unique_ptr<git_reference, decltype(&git_reference_free)> ref(
            up, git_reference_free);
        text("upstream", git_reference_shorthand(up));
        size_t a = 0, b = 0;
        if (!git_reference_target(up) ||
            git_graph_ahead_behind(&a, &b, repo.get(), oid,
                                   git_reference_target(up)) < 0)
          throw std::runtime_error("ahead behind");
        number("ahead", a);
        number("behind", b);
      }
    }
    auto commit = get<git_commit, git_commit_free>("commit", git_commit_lookup,
                                                   repo.get(), oid);
    number("committedAt", git_commit_time(commit.get()));
  }
  auto local = get<git_config, git_config_free>(
      "local config", git_config_open_level, cfg.get(), GIT_CONFIG_LEVEL_LOCAL);
  auto it = get<git_config_iterator, git_config_iterator_free>(
      "remotes", git_config_iterator_glob_new, local.get(),
      "^remote\\..*\\.url$");
  std::string remotes;
  git_config_entry *entry = nullptr;
  int rc;
  while ((rc = git_config_next(&entry, it.get())) == 0) {
    if (entry->value)
      remotes += std::string(entry->name) + " " + entry->value + "\n";
  }
  if (rc != GIT_ITEROVER)
    throw std::runtime_error("remote iteration");
  text("remoteConfig", remotes.c_str());
}
