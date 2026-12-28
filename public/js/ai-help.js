// How to start the responder, shared by every Ask AI (steps.js) and the editor (editor-ai.js). One "Copy responder
// prompt" button and a small (i): the steps as its tooltip, in a small popover on click (in place when it already sits
// in a popover, which would close). Never the whole prompt as a paragraph.
import { h, icon, popover, copyText } from './ui.js';
import { S } from './state.js';

const START = 'claude --model sonnet';
const STEPS = [
  `Open any AI app on this PC connected to Launchpad, e.g. Claude Code (${START}), Codex (codex) or Cursor's agent chat. Model: Sonnet for Claude, Luna for OpenAI; any other: Launchpad asks which.`,
  'Paste the responder prompt into it.',
  'Leave that session open: Ask AI and your notes on the timeline reach it at once.',
];
const line = () => S.app?.mcp?.ai?.responderLine || '';
const copy = () => copyText(line(), 'Copied: paste it into your AI app');

if (!document.getElementById('ai-help-css')) document.head.append(h('style', { id: 'ai-help-css' }, `
.responder-hint { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 2px 4px; }
.responder-hint .rh-q { width: 24px; height: 24px; }
.responder-hint > .rh-how { display: none; flex-basis: 100%; }
.responder-hint.open > .rh-how { display: block; }
.rh-how { margin: 2px 0 0; padding-left: 18px; font-size: 12px; line-height: 1.45; color: var(--muted); }
.rh-how code { font-size: 11.5px; white-space: nowrap; }
.rh-pop { max-width: 330px; gap: 8px; }`));

const how = () => h('ol.rh-how',
  h('li', 'Open any AI app connected to Launchpad, e.g. ', h('code', START), ', ', h('code', 'codex'), ' or Cursor\'s agent chat. Sonnet for Claude, Luna for OpenAI.'),
  h('li', 'Paste the responder prompt into it.'),
  h('li', 'Leave that session open: Ask AI and your notes reach it at once.'));

/** "Copy responder prompt" + (i). */
export function responderHint() {
  const el = h('span.responder-hint');
  el.append(
    h('button.btn.small.rh-copy', { type: 'button', title: 'Copies the sentence that makes a session of your AI app your responder:\n' + line(), onclick: copy }, icon('copy', 13), 'Copy responder prompt'),
    h('button.icon-btn.rh-q', { type: 'button', 'aria-label': 'How to start a responder', title: STEPS.map((s, i) => `${i + 1}. ${s}`).join('\n'),
      onclick: (e) => {
        if (el.closest('.popover')) { el.classList.toggle('open'); return; }
        popover(e.currentTarget, () => h('div.ask-pop.rh-pop', h('b', 'Start a responder'), how(),
          h('button.btn.small.primary', { type: 'button', onclick: copy }, icon('copy', 13), 'Copy responder prompt')));
      } }, icon('info', 14)),
    how());
  return el;
}
