#pragma once
#include <cstdint>
#include <node_api.h>
#include <stdexcept>
#include <string>
#include <vector>

// [LAW:effects-at-boundaries] Only the completion callback touches JS values.
// Node owns the task from successful queueing through delivery.
struct Reading {
  std::string path;
  int32_t pid{};
  std::vector<std::pair<std::string, std::string>> strings;
  std::vector<std::pair<std::string, int64_t>> numbers;

  void text(const char *k, const char *v) { strings.emplace_back(k, v); }
  void number(const char *k, int64_t v) { numbers.emplace_back(k, v); }
  void checkout();
  void services();
};
