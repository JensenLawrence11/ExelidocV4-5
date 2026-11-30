(function () {
  function appendLine(parent, text, start, ranges) {
    const end = start + text.length;
    const matches = ranges
      .filter((range) => range.start < end && range.end > start)
      .map((range) => ({
        start: Math.max(range.start - start, 0),
        end: Math.min(range.end - start, text.length),
      }))
      .sort((left, right) => left.start - right.start);
    let cursor = 0;
    for (const range of matches) {
      if (range.start > cursor) {
        parent.appendChild(document.createTextNode(text.slice(cursor, range.start)));
      }
      const startIndex = Math.max(cursor, range.start);
      if (range.end > startIndex) {
        const strong = document.createElement("strong");
        strong.textContent = text.slice(startIndex, range.end);
        parent.appendChild(strong);
        cursor = range.end;
      }
    }
    if (cursor < text.length) {
      parent.appendChild(document.createTextNode(text.slice(cursor)));
    }
  }

  function render(container, text, formatting) {
    container.replaceChildren();
    const blocks = Array.isArray(formatting?.blocks) ? formatting.blocks : [];
    if (!blocks.length) {
      container.textContent = text;
      return;
    }

    const ranges = Array.isArray(formatting.boldRanges) ? formatting.boldRanges : [];
    for (const block of blocks) {
      if (block.type === "list" && Array.isArray(block.items)) {
        const list = document.createElement("ul");
        for (const item of block.items) {
          const entry = document.createElement("li");
          appendLine(entry, text.slice(item.start, item.end), item.start, ranges);
          list.appendChild(entry);
        }
        container.appendChild(list);
      } else if (block.type === "paragraph") {
        const paragraph = document.createElement("p");
        appendLine(
          paragraph,
          text.slice(block.start, block.end),
          block.start,
          ranges,
        );
        container.appendChild(paragraph);
      }
    }
  }

  window.ExelidocLightFormatPreview = { render };
})();
