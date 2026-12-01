const turns = [];
const panel = document.querySelector('#chat-panel');
const toggle = document.querySelector('#chat-toggle');
const closeButton = document.querySelector('#chat-close');
const form = document.querySelector('#chat-form');
const input = form.elements.question;
const submit = form.querySelector('[type="submit"]');
const log = document.querySelector('#conversation');

function setChatOpen(open) {
  panel.hidden = !open;
  toggle.setAttribute('aria-expanded', String(open));
  if (open) {
    input.focus();
    log.scrollTop = log.scrollHeight;
  } else {
    toggle.focus();
  }
}

toggle.addEventListener('click', () => setChatOpen(panel.hidden));
closeButton.addEventListener('click', () => setChatOpen(false));
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !panel.hidden) {
    event.preventDefault();
    setChatOpen(false);
  }
});

async function ask(question) {
  const res = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question, history: turns.slice(-6) }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error?.message ?? 'Request failed. Please try again.');

  turns.push({ role: 'user', content: question }, { role: 'assistant', content: body.answer });
  return body;
}

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function message(role, text) {
  const entry = document.createElement('article');
  entry.className = 'message message-' + role;
  entry.setAttribute('aria-label', role === 'user' ? 'You' : 'Warehouse assistant');
  entry.append(element('p', text));
  return entry;
}

function renderResult(entry, result) {
  if (result.data?.rows.length) {
    const wrapper = document.createElement('div');
    wrapper.className = 'chat-table';
    const table = document.createElement('table');
    const header = table.createTHead().insertRow();
    for (const column of result.data.columns) header.append(element('th', column));
    const body = table.createTBody();
    for (const row of result.data.rows) {
      const tr = body.insertRow();
      for (const column of result.data.columns) tr.insertCell().textContent = row[column] ?? '';
    }
    wrapper.append(table);
    entry.append(wrapper);
    if (result.data.truncated) entry.append(element('p', 'Showing the first ' + result.data.rowCount + ' rows.'));
  }
  if (result.options?.length) {
    const options = document.createElement('div');
    options.className = 'chat-options';
    for (const option of result.options) {
      const choice = element('button', option);
      choice.type = 'button';
      choice.addEventListener('click', () => {
        if (submit.disabled) return;
        input.value = option;
        form.requestSubmit();
      });
      options.append(choice);
    }
    entry.append(options);
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (submit.disabled) return;
  const question = input.value.trim();
  if (!question) return;
  submit.disabled = true;
  input.value = '';
  const pending = message('assistant', 'Looking up your question…');
  pending.classList.add('chat-loading');
  log.append(message('user', question), pending);
  log.scrollTop = log.scrollHeight;
  input.focus();
  try {
    const result = await ask(question);
    const answer = message('assistant', result.answer);
    renderResult(answer, result);
    pending.replaceWith(answer);
  } catch (error) {
    const reply = message('assistant', error.message);
    reply.classList.add('chat-error');
    pending.replaceWith(reply);
    if (!input.value) input.value = question;
  } finally {
    submit.disabled = false;
    if (!panel.hidden) log.scrollTop = log.scrollHeight;
  }
});
