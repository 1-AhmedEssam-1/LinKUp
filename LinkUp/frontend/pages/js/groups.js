import { requestJson } from '/browser-common.js';
import { sendWithRetry } from '/reliability/retry.js';

const MAX_GROUP_NAME = 80;
const MAX_GROUP_MEMBERS = 100;
const MAX_VOICE_BYTES = 5 * 1024 * 1024;

export function newGroupId() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export async function lookupMember(username) {
  return requestJson(`/api/groups/member-lookup?${new URLSearchParams({ username })}`);
}
export async function fetchGroups() {
  return (await requestJson('/api/groups')).groups;
}
export async function fetchGroupDetail(groupId) {
  return (await requestJson(`/api/groups/${encodeURIComponent(groupId)}`)).group;
}
export async function fetchGroupHistory(groupId, before) {
  const suffix = before ? `?before=${encodeURIComponent(before)}` : '';
  return (await requestJson(`/api/groups/${encodeURIComponent(groupId)}/messages${suffix}`)).messages;
}
export async function createGroup({ groupId, name, members }) {
  return requestJson('/api/groups', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ groupId, name, members }),
  });
}
export function groupAudioUrl(messageId) {
  return `/api/groups/messages/${encodeURIComponent(messageId)}/audio`;
}
export async function sendGroupVoice(groupId, blob, durationMs, messageId) {
  if (!blob.size || blob.size > MAX_VOICE_BYTES) throw new Error('Choose an audio recording up to 5 MiB.');
  return sendWithRetry({ groupId, messageId }, {
    timeoutMs: 20000, maxRetries: 2,
    send: (_packet, { signal }) => requestJson(`/api/groups/voice?${new URLSearchParams({
      groupId, messageId, durationMs: String(durationMs),
    })}`, {
      method: 'POST', headers: { 'Content-Type': blob.type || 'application/octet-stream' },
      body: blob, signal,
    }, 18000),
  });
}

// Owns the dynamic username slots and the idempotent group UUID. A retry after
// an uncertain failure reuses the same UUID, matching the backend contract.
export function createGroupCreator({ form, nameInput, membersContainer, feedback, submitButton, cancelButton,
  me, onCreate, lookup = lookupMember } = {}) {
  const cache = new Map();
  let slots = [];
  let groupId = newGroupId();
  let creating = false;
  let timer, token = 0;

  function setSlot(slot, state, message = '') {
    slot.state = state;
    slot.valid = state === 'valid';
    slot.status.textContent = state === 'checking' ? 'Checking…' : state === 'valid' ? '✓ Username found' : message || '';
    slot.status.className = `member-status${state === 'invalid' ? ' error' : state === 'valid' ? ' success' : ''}`;
    if (state === 'invalid') slot.input.setAttribute('aria-invalid', 'true');
    else slot.input.removeAttribute('aria-invalid');
  }

  function addSlot(focus = false) {
    const wrapper = document.createElement('div');
    wrapper.className = 'group-member';
    const input = document.createElement('input');
    input.type = 'text'; input.autocomplete = 'off'; input.maxLength = 128;
    input.placeholder = 'Enter their exact username';
    input.setAttribute('aria-label', 'Group member username');
    const status = document.createElement('p');
    status.className = 'member-status'; status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    wrapper.append(input, status);
    const slot = { wrapper, input, status, value: '', state: 'empty', valid: false, user: null };
    input.addEventListener('input', () => {
      slot.value = input.value;
      feedback.textContent = '';
      schedule();
    });
    membersContainer.append(wrapper);
    slots.push(slot);
    if (focus) input.focus();
    if (wrapper.offsetParent) wrapper.scrollIntoView({ block: 'nearest' });
    return slot;
  }

  function removeExtraSlots() {
    // Keep a single trailing empty slot but never drop a filled one.
    while (slots.length > 1) {
      const last = slots.at(-1);
      if (last.value.trim() === '' && slots.at(-2).value.trim() === '') {
        last.wrapper.remove(); slots.pop(); continue;
      }
      break;
    }
  }

  function ensureTrailingSlot() {
    const last = slots.at(-1);
    if (last && last.value.trim() && last.state === 'valid' && slots.length < MAX_GROUP_MEMBERS) {
      if (slots.at(-1).value.trim()) addSlot();
    }
  }

  function updateSubmit() {
    const name = nameInput.value.trim();
    const entered = slots.filter(slot => slot.value.trim());
    const allValid = entered.every(slot => slot.state === 'valid');
    const canCreate = !creating && name.length > 0 && Array.from(name).length <= MAX_GROUP_NAME &&
      entered.length >= 1 && allValid;
    submitButton.disabled = !canCreate;
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(validate, 300);
    updateSubmit();
  }

  async function validate() {
    const current = ++token;
    const seen = new Map();
    const myName = typeof me === 'function' ? me() : me;
    const rawName = nameInput.value;
    if (Array.from(rawName.trim()).length > MAX_GROUP_NAME) {
      feedback.textContent = `Group names are at most ${MAX_GROUP_NAME} characters.`;
    } else if (feedback.textContent.startsWith('Group names are')) feedback.textContent = '';
    for (const slot of slots) {
      const value = slot.input.value.trim();
      slot.value = value;
      if (!value) { slot.user = null; setSlot(slot, 'empty'); continue; }
      const key = value.toLowerCase();
      if (myName && key === String(myName).toLowerCase()) {
        slot.user = null; setSlot(slot, 'invalid', 'You are already the group owner'); continue;
      }
      if (seen.has(key)) {
        slot.user = null; setSlot(slot, 'invalid', 'That username is already in the member list'); continue;
      }
      seen.set(key, slot);
      if (slot.user && slot.user.username.toLowerCase() === key) { setSlot(slot, 'valid'); continue; }
      setSlot(slot, 'checking');
    }
    removeExtraSlots();
    ensureTrailingSlot();
    updateSubmit();
    const pending = slots.filter(slot => slot.state === 'checking');
    await Promise.all(pending.map(async slot => {
      const key = slot.value.toLowerCase();
      let result = cache.get(key);
      if (!result) {
        try { result = await lookup(slot.value); cache.set(key, result); }
        catch (problem) {
          if (current !== token) return;
          setSlot(slot, 'invalid', problem.message || 'Could not check that username.');
          return;
        }
      }
      if (current !== token) return;
      if (result.exists) { slot.user = result.user; setSlot(slot, 'valid'); }
      else { slot.user = null; setSlot(slot, 'invalid', 'No account has that username.'); }
    }));
    if (current === token) { ensureTrailingSlot(); updateSubmit(); }
  }

  function reset() {
    clearTimeout(timer); token++;
    groupId = newGroupId(); creating = false;
    nameInput.value = ''; feedback.textContent = '';
    for (const slot of slots) slot.wrapper.remove();
    slots = [];
    addSlot();
    updateSubmit();
  }

  async function submit(event) {
    event?.preventDefault();
    if (submitButton.disabled) return;
    await validate();
    if (submitButton.disabled) return;
    const name = nameInput.value.trim();
    const members = slots.filter(slot => slot.state === 'valid').map(slot => slot.user.username);
    if (!members.length) return;
    creating = true; submitButton.disabled = true;
    feedback.textContent = 'Creating group…';
    try {
      const result = await createGroup({ groupId, name, members });
      feedback.textContent = '';
      onCreate?.(result.group, result.created);
      reset();
    } catch (problem) {
      if (Array.isArray(problem.members)) {
        for (const detail of problem.members) {
          const slot = slots.find(item => item.value.trim().toLowerCase() === String(detail.username || '').trim().toLowerCase());
          if (slot) { slot.user = null; setSlot(slot, 'invalid', detail.error || 'That member could not be added.'); }
        }
      }
      feedback.textContent = problem.message || 'Could not create the group. Please retry.';
    } finally {
      creating = false; updateSubmit();
    }
  }

  form?.addEventListener('submit', submit);
  nameInput?.addEventListener('input', () => { feedback.textContent = ''; schedule(); });
  cancelButton?.addEventListener('click', () => { reset(); });
  reset();

  return {
    reset, validate, focus() { slots[0]?.input.focus(); },
    get groupId() { return groupId; },
    get busy() { return creating; },
  };
}
