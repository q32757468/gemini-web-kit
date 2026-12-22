(function () {
  'use strict';

  if (window.__gwkUi) return;

  const SVG_NS = 'http://www.w3.org/2000/svg';

  window.__gwkUi = {
    createSvg(elements, size = 15, strokeWidth = 1.8) {
      const svg = document.createElementNS(SVG_NS, 'svg');
      svg.setAttribute('width', String(size));
      svg.setAttribute('height', String(size));
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('fill', 'none');
      svg.setAttribute('stroke', 'currentColor');
      svg.setAttribute('stroke-width', String(strokeWidth));
      svg.setAttribute('stroke-linecap', 'round');
      svg.setAttribute('stroke-linejoin', 'round');
      svg.style.flexShrink = '0';
      for (const def of elements) {
        const node = document.createElementNS(SVG_NS, def.tag || 'path');
        for (const [k, v] of Object.entries(def)) {
          if (k !== 'tag') node.setAttribute(k, String(v));
        }
        svg.appendChild(node);
      }
      return svg;
    },

    isDarkTheme() {
      try {
        const bg = getComputedStyle(document.body).backgroundColor || '';
        const m = bg.match(/\d+/g);
        if (m && m.length >= 3) {
          const lum = 0.299 * Number(m[0]) + 0.587 * Number(m[1]) + 0.114 * Number(m[2]);
          return lum < 128;
        }
      } catch (_) {}
      return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    },

    isNewChatUrl() {
      return /^(?:\/u\/\d+)?\/app\/?$/.test(location.pathname);
    },

    isNewChatPage() {
      if (!this.isNewChatUrl()) return false;
      const hasConversation = Boolean(document.querySelector('article'));
      const hasInputForm = Boolean(document.querySelector('form [role="textbox"]'));
      return !hasConversation && hasInputForm;
    },

    showToast(msg, duration = 4000) {
      if (!document.body) return;
      let toast = document.getElementById('gwk-toast');
      if (!toast) {
        toast = document.createElement('div');
        toast.id = 'gwk-toast';
        document.body.appendChild(toast);
      }
      toast.textContent = msg;
      toast.setAttribute('data-show', 'true');
      clearTimeout(toast.__timer);
      toast.__timer = setTimeout(() => {
        toast.setAttribute('data-show', 'false');
      }, duration);
    },
  };
})();
