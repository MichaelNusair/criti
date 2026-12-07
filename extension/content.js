/**
 * Runs on GitHub pull request pages. Its one job: when the interviewer points at
 * a file, scroll the diff to it and outline it. It points; it never explains —
 * the side panel only ever sends a path.
 *
 * GitHub anchors every file in a PR diff as `#diff-<sha256 of the path>`, in both
 * the classic and the newer files view, so that is the reliable handle. The
 * attribute selectors are a fallback for markup that has the path on it.
 */
(() => {
  async function anchorFor(path) {
    const bytes = new TextEncoder().encode(path);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return `diff-${[...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
  }

  function findFile(path, anchor) {
    const byId = document.getElementById(anchor);
    if (byId) return byId.closest('.file, [data-details-container-group="file"], [class*="Diff"]') || byId;
    const esc = CSS.escape(path);
    return document.querySelector(`[data-tagsearch-path="${esc}"], [data-path="${esc}"], [data-file-path="${esc}"]`);
  }

  function outline(node) {
    const before = node.style.outline;
    node.style.outline = '3px solid #2f5d50';
    node.style.outlineOffset = '2px';
    node.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setTimeout(() => { node.style.outline = before; }, 6000);
  }

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg?.type !== 'criti-point' || typeof msg.path !== 'string') return;
    (async () => {
      const anchor = await anchorFor(msg.path);
      const node = findFile(msg.path, anchor);
      if (node) { outline(node); reply({ found: true }); return; }
      // Not on the files view (or not loaded yet): go there, at that file.
      const pr = location.pathname.match(/^\/[^/]+\/[^/]+\/pull\/\d+/)?.[0];
      if (pr) location.assign(`${pr}/files#${anchor}`);
      reply({ found: false });
    })();
    return true;
  });
})();
