// In-window command menus. The browser owns the OS menu bar on macOS.
import { h, icon, popover } from './ui.js';

export const item = (label, run, key) => ({ label, run, key });
export function menuBar(groups) {
  const bar = h('nav.command-bar', { role: 'menubar', 'aria-label': 'Launchpad commands' });
  let current, dismiss, hovered;
  const triggers = Object.entries(groups).map(([name, entries], index) => {
    const id = name.toLowerCase();
    const trigger = h('button.command-trigger.' + id + '-btn' + (!index ? '.brand' : ''), {
      type: 'button', role: 'menuitem', tabindex: index ? -1 : 0, 'aria-label': name,
      'aria-haspopup': 'menu', 'aria-expanded': 'false', title: name + ' menu',
      onclick: e => {
        // Mouse movement already switched this menu. The accompanying click keeps it open.
        if (e.detail && hovered === trigger) {
          hovered = null;
          document.querySelector('#' + id + '-menu button:enabled')?.focus();
        } else if (current === trigger) dismiss();
        else open();
      },
      onpointerenter: e => { if (current && current !== trigger && e.pointerType === 'mouse') { open(); hovered = trigger; } },
      onfocus: () => { for (const t of triggers) t.tabIndex = t === trigger ? 0 : -1; },
      onkeydown: e => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          open(e.key === 'ArrowUp');
        } else switchMenu(e);
      },
    }, !index && h('span.brand-mark', icon('rocket', 17)), h('span', name));

    function switchMenu(e) {
      const dir = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      if (!dir) return;
      e.preventDefault();
      const next = triggers[(index + dir + triggers.length) % triggers.length];
      if (current) next.click();
      else next.focus();
    }
    function open(last = false) {
      const menu = h('div.menu.command-menu.' + id + '-menu', { role: 'menu', id: id + '-menu', 'aria-label': name });
      dismiss = popover(trigger, close => {
        for (const row of entries(trigger)) {
          if (row === null) { menu.append(h('hr', { role: 'separator' })); continue; }
          if (!row) continue;
          const { label, run, key } = row;
          menu.append(h('button.menu-item', {
            type: 'button', role: 'menuitem', tabindex: -1, disabled: !run,
            dataset: { command: label.toLowerCase().replace(/[^a-z]+/g, '-').replace(/-$/, '') },
            onclick: () => { close(); run(); }
          }, h('b', label), key && h('kbd', key)));
        }
        return menu;
      }, { onClose: () => {
        current = dismiss = hovered = null;
        trigger.setAttribute('aria-expanded', 'false');
        trigger.removeAttribute('aria-controls');
      } });
      current = trigger;
      trigger.setAttribute('aria-expanded', 'true');
      trigger.setAttribute('aria-controls', menu.id);
      for (const t of triggers) t.tabIndex = t === trigger ? 0 : -1;
      const enabled = [...menu.querySelectorAll('button:enabled')];
      enabled.at(last ? -1 : 0)?.focus();
      menu.onkeydown = e => {
        e.stopPropagation();
        const i = enabled.indexOf(document.activeElement);
        if (['Escape', 'Tab'].includes(e.key)) {
          if (e.key === 'Escape') e.preventDefault();
          dismiss();
          trigger.focus();
        } else if (['ArrowUp','ArrowDown','Home','End'].includes(e.key)) {
          e.preventDefault();
          const n = e.key === 'Home' ? 0 : e.key === 'End' ? -1 : i + (e.key === 'ArrowUp' ? -1 : 1);
          enabled[(n + enabled.length) % enabled.length].focus();
        } else if (e.key.length === 1 && e.key !== ' ' && !e.metaKey && !e.ctrlKey && !e.altKey) {
          e.preventDefault();
          [...enabled.slice(i + 1), ...enabled.slice(0, i + 1)]
            .find(b => b.textContent.toLowerCase().startsWith(e.key.toLowerCase()))?.focus();
        } else switchMenu(e);
      };
    }
    return trigger;
  });
  bar.append(...triggers);
  return bar;
}
