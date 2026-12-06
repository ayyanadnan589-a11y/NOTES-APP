import { auth, db } from './firebase.js';
import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
} from 'firebase/auth';
import {
  doc, getDoc, setDoc, updateDoc, addDoc, deleteDoc,
  collection, query, where, orderBy, onSnapshot, serverTimestamp,
} from 'firebase/firestore';

const $ = (id) => document.getElementById(id);
const USER_RE = /^[a-z0-9_]{3,20}$/;
const MAX_FILE = 500 * 1024; // keeps the base64 note under Firestore's 1 MiB document limit
const toEmail = (username) => `${username}@notesapp.local`;

let user = null;
let profile = null;
let myNotes = [];
let sharedNotes = [];
let unsubs = [];
let tab = 'mine';
let editingId = null;
let pendingAttachment = null;
let signingUp = false;

/* ---------- helpers ---------- */
function h(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v);
  }
  for (const k of kids) if (k) n.append(k);
  return n;
}

function friendly(e) {
  const map = {
    'auth/invalid-credential': 'Wrong username or password.',
    'auth/invalid-login-credentials': 'Wrong username or password.',
    'auth/user-not-found': 'Wrong username or password.',
    'auth/wrong-password': 'Wrong username or password.',
    'auth/email-already-in-use': 'That username is already taken.',
    'auth/weak-password': 'Password must be at least 6 characters.',
    'auth/network-request-failed': 'Network error. Check your connection.',
    'auth/too-many-requests': 'Too many attempts. Try again later.',
    'auth/operation-not-allowed': 'Enable Email/Password sign-in in Firebase Authentication.',
    'auth/invalid-api-key': 'Invalid Firebase API key. Check .env.local.',
    'permission-denied': 'Permission denied by Firestore rules.',
    'failed-precondition': 'Missing Firestore index. Deploy firestore.indexes.json.',
    unavailable: 'Firestore is unreachable right now.',
  };
  return map[e.code] || `Something went wrong (${e.code || e.message}).`;
}

function setMsg(el, text, ok = false) {
  el.textContent = text;
  el.classList.toggle('ok', ok);
}

/* ---------- theme + font size (saved on this device) ---------- */
function applyPrefs() {
  const theme = localStorage.getItem('theme') || 'dark';
  const fs = Number(localStorage.getItem('fontSize')) || 16;
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.fontSize = `${fs}px`;
  $('theme-select').value = theme;
  $('fs-range').value = fs;
  $('fs-label').textContent = fs;
}
$('theme-select').addEventListener('change', (e) => {
  localStorage.setItem('theme', e.target.value);
  applyPrefs();
});
$('fs-range').addEventListener('input', (e) => {
  localStorage.setItem('fontSize', e.target.value);
  applyPrefs();
});
applyPrefs();

/* ---------- auth ---------- */
function readCreds(forSignup) {
  const username = $('username').value.trim().toLowerCase();
  const password = $('password').value;
  if (!USER_RE.test(username)) return { error: 'Username: 3-20 characters, letters, numbers or underscore only.' };
  if (password.length < 6) return { error: 'Password must be at least 6 characters.' };
  if (forSignup && !$('share-choice').value) return { error: 'Please choose whether you allow sharing of your notes.' };
  return { username, password };
}

$('auth-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  setMsg($('auth-error'), '');
  const c = readCreds(false);
  if (c.error) return setMsg($('auth-error'), c.error);
  try {
    await signInWithEmailAndPassword(auth, toEmail(c.username), c.password);
  } catch (e) {
    setMsg($('auth-error'), friendly(e));
  }
});

$('signup-btn').addEventListener('click', async () => {
  setMsg($('auth-error'), '');
  const c = readCreds(true);
  if (c.error) return setMsg($('auth-error'), c.error);
  signingUp = true;
  try {
    const cred = await createUserWithEmailAndPassword(auth, toEmail(c.username), c.password);
    await setDoc(doc(db, 'users', cred.user.uid), {
      username: c.username,
      role: 'user',
      allowSharing: $('share-choice').value === 'yes',
      createdAt: serverTimestamp(),
    });
    await startApp(cred.user);
  } catch (e) {
    setMsg($('auth-error'), friendly(e));
    if (auth.currentUser) await signOut(auth);
  } finally {
    signingUp = false;
  }
});

$('logout-btn').addEventListener('click', () => signOut(auth));

onAuthStateChanged(auth, async (u) => {
  if (signingUp) return;
  if (u) await startApp(u);
  else showAuth();
});

function showAuth() {
  unsubs.forEach((f) => f());
  unsubs = [];
  user = null; profile = null; myNotes = []; sharedNotes = [];
  $('app-view').hidden = true;
  $('auth-view').hidden = false;
  $('password').value = '';
}

async function startApp(u) {
  try {
    const snap = await getDoc(doc(db, 'users', u.uid));
    if (!snap.exists()) {
      setMsg($('auth-error'), 'Profile not found. Create the account again.');
      await signOut(auth);
      return;
    }
    user = u;
    profile = snap.data();
    $('who').textContent = `${profile.username} (${profile.role})`;
    $('allow-sharing').checked = profile.allowSharing;
    $('auth-view').hidden = true;
    $('app-view').hidden = false;
    setMsg($('auth-error'), '');
    subscribe();
    render();
  } catch (e) {
    setMsg($('auth-error'), friendly(e));
    await signOut(auth);
  }
}

/* ---------- Firestore reads ---------- */
function subscribe() {
  unsubs.forEach((f) => f());
  const onErr = (e) => setMsg($('app-msg'), friendly(e));
  const toList = (s) => s.docs.map((d) => ({ id: d.id, ...d.data() }));
  unsubs = [
    onSnapshot(
      query(collection(db, 'notes'), where('ownerId', '==', user.uid), orderBy('updatedAt', 'desc')),
      (s) => { myNotes = toList(s); render(); }, onErr),
    onSnapshot(
      query(collection(db, 'notes'), where('shared', '==', true), orderBy('updatedAt', 'desc')),
      (s) => { sharedNotes = toList(s); render(); }, onErr),
  ];
}

/* ---------- rendering ---------- */
document.querySelectorAll('.tab').forEach((b) =>
  b.addEventListener('click', () => { tab = b.dataset.tab; setMsg($('app-msg'), ''); render(); }));
$('search').addEventListener('input', render);

function attachmentEl(a) {
  if (!a) return null;
  if (a.type.startsWith('image/')) return h('img', { src: a.data, alt: a.name });
  if (a.type.startsWith('audio/')) return h('audio', { src: a.data, controls: '' });
  return h('video', { src: a.data, controls: '' });
}

function noteCard(n) {
  const when = n.updatedAt ? n.updatedAt.toDate().toLocaleString() : 'saving…';
  const actions = h('div', { class: 'row' });
  if (tab === 'mine') {
    actions.append(
      h('button', { onclick: () => openEditor(n) }, 'Edit'),
      h('button', { onclick: () => run(() => updateDoc(doc(db, 'notes', n.id), { deleted: true, shared: false, updatedAt: serverTimestamp() })) }, 'Move to bin'));
  } else if (tab === 'bin') {
    actions.append(
      h('button', { onclick: () => run(() => updateDoc(doc(db, 'notes', n.id), { deleted: false, updatedAt: serverTimestamp() })) }, 'Restore'),
      h('button', { onclick: () => confirm('Delete forever?') && run(() => deleteDoc(doc(db, 'notes', n.id))) }, 'Delete forever'));
  } else if (profile.role === 'admin') {
    actions.append(h('button', { onclick: () => confirm('Admin delete this note?') && run(() => deleteDoc(doc(db, 'notes', n.id))) }, 'Delete (admin)'));
  }
  return h('article', { class: 'note' },
    h('h3', {}, n.title),
    h('div', { class: 'muted' }, `${n.ownerName} · ${when}${n.shared ? ' · shared' : ''}`),
    n.body ? h('p', {}, n.body) : null,
    attachmentEl(n.attachment),
    actions);
}

function render() {
  if (!user) return;
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  const settings = tab === 'settings';
  $('settings').hidden = !settings;
  $('list').hidden = settings;
  $('search').hidden = settings;
  $('add-btn').hidden = tab !== 'mine';
  if (settings) return;
  const q = $('search').value.trim().toLowerCase();
  let items = tab === 'shared' ? sharedNotes.filter((n) => !n.deleted)
    : myNotes.filter((n) => (tab === 'bin' ? n.deleted : !n.deleted));
  items = items.filter((n) => !q || n.title.toLowerCase().includes(q) || n.body.toLowerCase().includes(q));
  $('list').replaceChildren(...(items.length ? items.map(noteCard) : [h('p', { class: 'muted' }, 'Nothing here yet.')]));
}

async function run(fn) {
  setMsg($('app-msg'), '');
  try { await fn(); } catch (e) { setMsg($('app-msg'), friendly(e)); }
}

/* ---------- editor ---------- */
function showAttachInfo() {
  $('ed-attach-info').textContent = pendingAttachment ? `Attached: ${pendingAttachment.name}` : 'No attachment.';
  $('ed-remove-file').hidden = !pendingAttachment;
}

function openEditor(note) {
  editingId = note ? note.id : null;
  pendingAttachment = note ? note.attachment : null;
  $('editor-title').textContent = note ? 'Edit note' : 'New note';
  $('ed-title').value = note ? note.title : '';
  $('ed-body').value = note ? note.body : '';
  $('ed-file').value = '';
  $('ed-shared').checked = note ? note.shared : false;
  $('ed-shared').disabled = !profile.allowSharing;
  setMsg($('ed-error'), '');
  showAttachInfo();
  $('editor').showModal();
}

$('add-btn').addEventListener('click', () => openEditor(null));
$('ed-cancel').addEventListener('click', () => $('editor').close());
$('ed-remove-file').addEventListener('click', () => { pendingAttachment = null; $('ed-file').value = ''; showAttachInfo(); });

$('ed-file').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  if (file.size > MAX_FILE) {
    e.target.value = '';
    return setMsg($('ed-error'), 'File is too large. Maximum is 500 KB.');
  }
  if (!/^(image|audio|video)\//.test(file.type)) {
    e.target.value = '';
    return setMsg($('ed-error'), 'Only image, audio or video files are allowed.');
  }
  const reader = new FileReader();
  reader.onload = () => {
    pendingAttachment = { name: file.name.slice(0, 120), type: file.type, data: reader.result };
    setMsg($('ed-error'), '');
    showAttachInfo();
  };
  reader.onerror = () => setMsg($('ed-error'), 'Could not read that file.');
  reader.readAsDataURL(file);
});

$('editor-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const title = $('ed-title').value.trim();
  const body = $('ed-body').value;
  if (!title) return setMsg($('ed-error'), 'Title is required.');
  if (title.length > 100) return setMsg($('ed-error'), 'Title must be 100 characters or less.');
  if (body.length > 5000) return setMsg($('ed-error'), 'Text must be 5000 characters or less.');
  const data = { title, body, shared: $('ed-shared').checked && profile.allowSharing, attachment: pendingAttachment };
  try {
    if (editingId) {
      await updateDoc(doc(db, 'notes', editingId), { ...data, updatedAt: serverTimestamp() });
    } else {
      await addDoc(collection(db, 'notes'), {
        ownerId: user.uid,
        ownerName: profile.username,
        deleted: false,
        ...data,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    $('editor').close();
  } catch (e) {
    setMsg($('ed-error'), friendly(e));
  }
});

/* ---------- settings actions ---------- */
$('allow-sharing').addEventListener('change', async (e) => {
  const allow = e.target.checked;
  await run(async () => {
    if (!allow) {
      // Turning sharing off also un-shares existing notes.
      for (const n of myNotes.filter((x) => x.shared)) {
        await updateDoc(doc(db, 'notes', n.id), { shared: false, updatedAt: serverTimestamp() });
      }
    }
    await updateDoc(doc(db, 'users', user.uid), { allowSharing: allow });
    profile.allowSharing = allow;
    setMsg($('app-msg'), 'Sharing preference saved.', true);
  });
  e.target.checked = profile.allowSharing;
});

$('sample-btn').addEventListener('click', () => run(async () => {
  const samples = [
    ['Demo: Biology lecture 1 (fictional)', 'Cells are the basic unit of life. Mitochondria produce energy.'],
    ['Demo: History handout (fictional)', 'Key dates: 1450 printing press, 1492 voyage, 1789 revolution.'],
    ['Demo: Shopping list (fictional)', 'Notebook, pens, headphones, snacks.'],
  ];
  for (const [title, body] of samples) {
    await addDoc(collection(db, 'notes'), {
      ownerId: user.uid, ownerName: profile.username, title, body,
      shared: false, deleted: false, attachment: null,
      createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
    });
  }
  setMsg($('app-msg'), 'Added 3 sample notes.', true);
}));

// Verification helper: a normal user must NOT be able to make themselves admin.
$('denied-btn').addEventListener('click', async () => {
  try {
    await updateDoc(doc(db, 'users', user.uid), { role: 'admin' });
    setMsg($('app-msg'), 'Unexpected: role change was allowed. Check firestore.rules!');
  } catch (e) {
    setMsg($('app-msg'), e.code === 'permission-denied'
      ? 'Denied as expected: you cannot change your own role.'
      : friendly(e), e.code === 'permission-denied');
  }
});
