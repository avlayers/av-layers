(() => {
  const show = () => {
    const root = document.getElementById('app');
    if (!root || root.hasChildNodes()) return;
    const box = document.createElement('p');
    const reload = document.createElement('button');
    box.className = 'toast glass';
    box.dataset.tone = 'error';
    box.setAttribute('role', 'alert');
    reload.type = 'button';
    reload.textContent = 'Reload';
    reload.addEventListener('click', () => location.reload());
    box.append("Couldn't load ", reload);
    root.append(box);
  };
  addEventListener('error', event => {
    const t = event.target;
    if (!t || t.tagName !== 'SCRIPT' || t.type !== 'module' || !t.src || !t.src.startsWith(`${location.origin}/`)) return;
    if (document.getElementById('app')) show();
    else document.addEventListener('DOMContentLoaded', show, { once: true });
  }, true);
})();
