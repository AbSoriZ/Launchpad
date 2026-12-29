// The command menus: drawn in the window, or shown by the Mac app in the menu bar at the top of the screen.
import { h, icon, popover, dismissPopover } from './ui.js';

export const item = (label, run, key) => ({ label, run, key });

/** The Mac app's window program (launcher/mac/Window.swift) shows these menus itself, so the page draws none. */
export const nativeMenus = !!window.launchpadNativeMenus;
const TEXT = { undo: 'Undo', redo: 'Redo', cut: 'Cut', copy: 'Copy', paste: 'Paste', 'select-all': 'Select All' };
/** What the Mac app asks for: read() gives every menu as JSON, run() does one command. `anchor` gives pickers a place to open. */
export function serveNativeMenus(groups, anchor) {
  const typing = () => {
    const el = document.activeElement;
    return !!el && (el.isContentEditable || el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !/^(button|checkbox|radio|range|color|file|submit|reset)$/i.test(el.type)));
  };
  const blocked = () => !!document.querySelector('.backdrop, .app-cover');   // the window's own menus are covered then too
  const rows = name => groups[name](anchor()).filter(row => row !== false && row !== undefined);
  // `text`: the Mac's own command for text. In a text field, or with no timeline open, Edit acts on text.
  const textRows = () => Object.entries(TEXT).flatMap(([text, label]) => [...(text === 'cut' ? [null] : []), { label, text }]);
  window.launchpadMenus = {
    read() {
      const off = blocked();
      return JSON.stringify(Object.fromEntries(Object.keys(groups).map(name => {
        let list = rows(name).map(row => row && { label: row.label, key: row.key || '', enabled: !!row.run && !off });
        if (name === 'Edit') {
          const timeline = list.some(row => row?.label === 'Select All Clips');
          if (timeline && (typing() || off)) list = [...textRows(), null, ...list.slice(list.findIndex(row => row?.label === 'Select All Clips') + 1)];
          else if (!timeline) list = [...textRows(), null, ...list];
        }
        return [name, list];
      })));
    },
    /** False: nothing was done (the menu was out of date, or a dialog is open). Quitting is always possible. */
    run(name, label) {
      const row = rows(name).find(r => r?.label === label);
      if (!row?.run || (blocked() && !label.startsWith('Quit'))) return false;
      dismissPopover();
      row.run();
      return true;
    },
  };
  window.webkit?.messageHandlers?.lpMenus?.postMessage('ready');
}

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
