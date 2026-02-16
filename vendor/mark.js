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
      })
      .map(function (range) {
        return {
          start: Math.floor(range.start),
          length: Math.floor(range.length)
        };
      });
  }

  function Mark(ctx) {
    this.ctx = ctx;
  }

  Mark.prototype.markRanges = function (ranges, options) {
    var self = this;
    var opts = options || {};
    var normalized = normalizeRanges(ranges);
    var elementTag = opts.element || "mark";
    var className = opts.className || "";
    var each = typeof opts.each === "function" ? opts.each : null;
    var done = typeof opts.done === "function" ? opts.done : null;

    normalized.forEach(function (entry) {
      var index = getTextNodes(self.ctx);
      var startRef = findNodeOffset(index, entry.start);
      var endRef = findNodeOffset(index, entry.start + entry.length);

      if (!startRef || !endRef) {
        return;
      }

      var range = self.ctx.ownerDocument.createRange();
      try {
        range.setStart(startRef.node, startRef.offset);
        range.setEnd(endRef.node, endRef.offset);
      } catch (_err) {
        return;
      }

      var wrapper = self.ctx.ownerDocument.createElement(elementTag);
      if (className) {
        wrapper.className = className;
      }

      var fragment;
      try {
        fragment = range.extractContents();
      } catch (_err2) {
        return;
      }

      wrapper.appendChild(fragment);
      range.insertNode(wrapper);

      if (each) {
        each(wrapper);
      }
    });

    if (done) {
      done();
    }
  };

  Mark.prototype.unmark = function (options) {
    var opts = options || {};
    var className = opts.className || "";
    var selector = className ? "mark." + className + ", span." + className : "mark, span";
    var elements = this.ctx.querySelectorAll(selector);

    for (var i = 0; i < elements.length; i += 1) {
      var el = elements[i];
      if (!el.parentNode) {
        continue;
      }
      while (el.firstChild) {
        el.parentNode.insertBefore(el.firstChild, el);
      }
      el.parentNode.removeChild(el);
    }
  };

  global.Mark = Mark;
})(window);
