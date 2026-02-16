/*
 * Lightweight Mark.js-compatible subset for ContextLens.
 * Supports markRanges() and unmark() used by this extension.
 */
(function markFactory(global) {
  "use strict";

  function getTextNodes(root) {
    var nodes = [];
    if (!root || !root.ownerDocument) {
      return nodes;
    }

    var walker = root.ownerDocument.createTreeWalker(
      root,
      NodeFilter.SHOW_TEXT,
      {
        acceptNode: function (node) {
          if (!node || !node.nodeValue || !node.nodeValue.length) {
            return NodeFilter.FILTER_REJECT;
          }

          var parent = node.parentElement;
          if (!parent) {
            return NodeFilter.FILTER_REJECT;
          }

          var tag = parent.tagName;
          if (
            tag === "SCRIPT" ||
            tag === "STYLE" ||
            tag === "NOSCRIPT" ||
            tag === "TEXTAREA"
          ) {
            return NodeFilter.FILTER_REJECT;
          }

          return NodeFilter.FILTER_ACCEPT;
        }
      }
    );

    var current;
    var start = 0;
    while ((current = walker.nextNode())) {
      var length = current.nodeValue.length;
      nodes.push({
        node: current,
        start: start,
        end: start + length
      });
      start += length;
    }

    return nodes;
  }

  function findNodeOffset(index, absoluteOffset) {
    for (var i = 0; i < index.length; i += 1) {
      var item = index[i];
      if (absoluteOffset >= item.start && absoluteOffset <= item.end) {
        return {
          node: item.node,
          offset: absoluteOffset - item.start
        };
      }
    }
    return null;
  }

  function normalizeRanges(ranges) {
    if (!Array.isArray(ranges)) {
      return [];
    }

    return ranges
      .filter(function (range) {
        return (
          range &&
          Number.isFinite(range.start) &&
          Number.isFinite(range.length) &&
          range.length > 0 &&
          range.start >= 0
        );
