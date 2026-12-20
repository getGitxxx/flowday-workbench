const dialog = document.querySelector('#taskDialog');
const panel = document.querySelector('#attachmentsPanel');

if (dialog && panel && window.FlowdayAuth) {
  panel.innerHTML = `
    <div class="attachments-head">
      <div>
        <p class="attachments-eyebrow">ATTACHMENTS</p>
        <h3>附件</h3>
      </div>
      <span class="attachments-hint">图片或文本 · 最大 3.5MB</span>
    </div>
    <div class="attachment-list" id="attachmentList" aria-live="polite"></div>
    <label class="attachment-drop" id="attachmentDrop" tabindex="0">
      <input id="attachmentInput" type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,text/plain,text/markdown,text/csv,application/json,.md,.csv,.txt,.json">
      <span class="attachment-drop-title">选择或拖入文件</span>
      <span class="attachment-drop-sub">登录后可下载，对象存储为私有访问</span>
    </label>
    <p class="attachment-message" id="attachmentMessage" role="status"></p>
  `;

  const list = panel.querySelector('#attachmentList');
  const input = panel.querySelector('#attachmentInput');
  const drop = panel.querySelector('#attachmentDrop');
  const message = panel.querySelector('#attachmentMessage');

  let taskId = null;
  let uploading = false;

  function setMessage(text, tone = 'muted') {
    message.textContent = text || '';
    message.dataset.tone = tone;
  }

  function formatSize(bytes) {
    const size = Number(bytes) || 0;
    if (size < 1024) return `${size} B`;
    if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
    return `${(size / 1024 / 1024).toFixed(1)} MB`;
  }

  function render(items = []) {
    list.replaceChildren();

    if (!items.length) {
      const empty = document.createElement('p');
      empty.className = 'attachment-empty';
      empty.textContent = '还没有附件。';
      list.append(empty);
      return;
    }

    items.forEach((item) => {
      const row = document.createElement('article');
      row.className = 'attachment-row';

      const link = document.createElement('a');
      link.className = 'attachment-link';
      link.href = item.downloadUrl;
      link.target = '_blank';
      link.rel = 'noopener';

      if ((item.mimeType || '').startsWith('image/')) {
        const thumb = document.createElement('img');
        thumb.src = item.downloadUrl;
        thumb.alt = item.filename;
        thumb.loading = 'lazy';
        link.append(thumb);
      } else {
        const icon = document.createElement('span');
        icon.className = 'attachment-icon';
        icon.textContent = 'TXT';
        link.append(icon);
      }

      const meta = document.createElement('span');
      meta.className = 'attachment-meta';
      const name = document.createElement('strong');
      name.textContent = item.filename;
      const detail = document.createElement('small');
      detail.textContent = `${formatSize(item.sizeBytes)} · ${new Date(item.createdAt).toLocaleDateString('zh-CN')}`;
      meta.append(name, detail);
      link.append(meta);

      const actions = document.createElement('span');
      actions.className = 'attachment-actions';
      const download = document.createElement('a');
      download.href = item.downloadUrl;
      download.textContent = '下载';
      download.setAttribute('download', item.filename);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = '删除';
      remove.setAttribute('aria-label', `删除附件 ${item.filename}`);
      remove.addEventListener('click', () => removeAttachment(item.id));
      actions.append(download, remove);

      row.append(link, actions);
      list.append(row);
    });
  }

  async function load() {
    if (!taskId) return;
    try {
      const response = await window.FlowdayAuth.request(
        `/api/attachments?taskId=${encodeURIComponent(taskId)}`
      );
      const data = await response.json().catch(() => ({ attachments: [] }));
      if (!response.ok) throw new Error(data.error?.message || '加载失败');
      render(data.attachments || []);
    } catch (error) {
      setMessage(error.message || '附件加载失败。', 'error');
    }
  }

  async function upload(file) {
    if (!file || !taskId || uploading) return;
    if (file.size > 3_500_000) {
      setMessage('文件超过 3.5MB 限制。', 'error');
      return;
    }

    uploading = true;
    setMessage(`正在上传 ${file.name}…`);
    try {
      const response = await window.FlowdayAuth.request(
        `/api/attachments?taskId=${encodeURIComponent(taskId)}`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/octet-stream',
            'x-file-name': encodeURIComponent(file.name)
          },
          body: file
        }
      );
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setMessage(data?.error?.message || '上传失败。', 'error');
        return;
      }
      setMessage('附件已上传。', 'success');
      await load();
    } catch {
      setMessage('网络异常，上传未完成。', 'error');
    } finally {
      uploading = false;
      input.value = '';
    }
  }

  async function removeAttachment(id) {
    if (!window.confirm('确定删除这个附件？对象存储中的文件也会被删除。')) return;
    try {
      const response = await window.FlowdayAuth.request('/api/attachments/delete', {
        method: 'POST',
        body: JSON.stringify({ id })
      });
      if (!response.ok) throw new Error();
      setMessage('附件已删除。');
      await load();
    } catch {
      setMessage('删除失败，请稍后重试。', 'error');
    }
  }

  input.addEventListener('change', () => {
    const files = [...(input.files || [])];
    files.forEach(upload);
  });

  ['dragenter', 'dragover'].forEach((eventName) => {
    drop.addEventListener(eventName, (event) => {
      event.preventDefault();
      drop.classList.add('is-dragging');
    });
  });
  ['dragleave', 'drop'].forEach((eventName) => {
    drop.addEventListener(eventName, (event) => {
      event.preventDefault();
      drop.classList.remove('is-dragging');
    });
  });
  drop.addEventListener('drop', (event) => {
    const file = event.dataTransfer?.files?.[0];
    if (file) upload(file);
  });
  drop.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      input.click();
    }
  });

  new MutationObserver(() => {
    if (!dialog.open) {
      panel.hidden = true;
      taskId = null;
      return;
    }

    if (dialog.dataset.mode === 'edit' && dialog.dataset.taskId) {
      taskId = dialog.dataset.taskId;
      panel.hidden = false;
      setMessage('');
      load();
    } else {
      taskId = null;
      panel.hidden = true;
    }
  }).observe(dialog, { attributes: true, attributeFilter: ['open', 'data-task-id', 'data-mode'] });
}
