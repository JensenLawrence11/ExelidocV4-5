(() => {
  const MAX_FILES = 3;
  const MAX_FILE_BYTES = 4 * 1024 * 1024;
  const MAX_TOTAL_BYTES = 6 * 1024 * 1024;
  const ALLOWED_EXTENSIONS = new Set([
    ".csv", ".tsv", ".txt", ".md", ".json", ".xlsx", ".docx", ".pdf",
  ]);

  function getExtension(filename) {
    const dot = filename.lastIndexOf(".");
    return dot < 0 ? "" : filename.slice(dot).toLowerCase();
  }

  async function encodeFile(file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const chunks = [];
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
      chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 0x8000)));
    }
    return { name: file.name, contentBase64: btoa(chunks.join("")) };
  }

  function mount(container) {
    const section = document.createElement("details");
    section.className = "exelidoc-file-context-picker";
    section.innerHTML = `
      <summary>Use files from your computer (optional)</summary>
      <label class="exelidoc-file-context-label">Choose up to 3 files (6 MB total)</label>
      <input type="file" multiple aria-label="Choose local files as optional AI context" accept=".csv,.tsv,.txt,.md,.json,.xlsx,.docx,.pdf" />
      <div class="exelidoc-file-context-list"></div>
      <div class="exelidoc-file-context-status" role="status" aria-live="polite"></div>
      <p class="exelidoc-file-context-note">When you request a preview, files are uploaded to Exelidoc for text extraction; only the extracted text is sent to the AI. Do not select sensitive files unless you are authorized to share them.</p>
    `;
    const input = section.querySelector('input[type="file"]');
    const list = section.querySelector(".exelidoc-file-context-list");
    const status = section.querySelector(".exelidoc-file-context-status");
    let files = [];

    function renderFiles() {
      list.replaceChildren();
      files.forEach((file, index) => {
        const row = document.createElement("div");
        row.className = "exelidoc-file-context-item";
        const name = document.createElement("span");
        name.textContent = file.name;
        const remove = document.createElement("button");
        remove.type = "button";
        remove.textContent = "Remove";
        remove.setAttribute("aria-label", `Remove ${file.name}`);
        remove.addEventListener("click", () => {
          files.splice(index, 1);
          renderFiles();
          status.textContent = files.length ? `${files.length} file(s) selected.` : "";
        });
        row.append(name, remove);
        list.append(row);
      });
    }

    input.addEventListener("change", () => {
      const additions = Array.from(input.files || []);
      input.value = "";
      if (!additions.length) return;

      const nextFiles = [...files];
      for (const file of additions) {
        if (!ALLOWED_EXTENSIONS.has(getExtension(file.name))) {
          status.textContent = `${file.name} is not a supported file type.`;
          return;
        }
        if (!file.size || file.size > MAX_FILE_BYTES) {
          status.textContent = `${file.name} must be between 1 byte and 4 MB.`;
          return;
        }
        const duplicate = nextFiles.some((existing) => (
          existing.name === file.name
          && existing.size === file.size
          && existing.lastModified === file.lastModified
        ));
        if (!duplicate) nextFiles.push(file);
      }
      if (nextFiles.length > MAX_FILES) {
        status.textContent = "Choose no more than 3 files.";
        return;
      }
      if (nextFiles.reduce((total, file) => total + file.size, 0) > MAX_TOTAL_BYTES) {
        status.textContent = "Selected files must be 6 MB or smaller in total.";
        return;
      }
      files = nextFiles;
      renderFiles();
      status.textContent = files.length ? `${files.length} file(s) selected.` : "";
    });

    container.append(section);
    return {
      async getSelectedFiles() {
        return Promise.all(files.map(encodeFile));
      },
      getSelectedTitles() {
        return files.map((file) => file.name);
      },
      clear() {
        files = [];
        input.value = "";
        list.replaceChildren();
        status.textContent = "";
      },
    };
  }

  window.ExelidocFileContextPicker = { mount };
})();
