# Notes App (Vite + Firebase Auth + Firestore + Vercel)

One place for your text notes, plus small image / audio / video attachments. Dark mode by default (black background, silver-white text, bottle-green buttons), light mode and adjustable font size in Settings, and a recycle bin.

## System design summary

- **Login**: you type a username + password. The app turns the username into a hidden email (`username@notesapp.local`) and uses Firebase Email/Password auth.
- **Notes**: every note belongs to one user (`ownerId`). Private by default. Normal users can create unlimited notes.
- **Sharing rule**: at sign-up the user chooses whether they allow sharing. Only users who said yes can tick "Share this note". Shared notes appear in the **Shared** tab for all signed-in users. Turning the setting off un-shares everything.
- **Roles**: `user` (default) and `admin`. Admin is never set by the app; you set it by hand in the Firebase console. Admins can read user profiles and delete any note (moderation), but cannot read other people's private notes.
- **Recycle bin**: "Move to bin" sets `deleted: true`; Restore sets it back; "Delete forever" removes the document.
- **Attachments**: stored inside the note document as base64 (max 500 KB each) so no paid Firebase Storage is needed. Short audio clips and images fit; long videos do not. For big files, move to Firebase Storage later.
- **Security**: all permissions are enforced in `firestore.rules` (deny by default, validated writes, users cannot change their own role).

## Folder layout

```
notes-app/
├── .env.example          # copy to .env.local
├── .gitignore
├── firebase.json
├── firestore.indexes.json
├── firestore.rules
├── index.html
├── package.json
├── README.md
└── src/
    ├── firebase.js       # the only Firebase initialization
    ├── main.js           # login, notes, bin, settings
    └── style.css
```

## Firestore data model

| Collection | Document ID | Fields |
|---|---|---|
| `users` | Auth UID | `username` (string), `role` (`user` or `admin`), `allowSharing` (bool), `createdAt` (timestamp) |
| `notes` | auto ID | `ownerId`, `ownerName`, `title` (1-100), `body` (max 5000), `shared` (bool), `deleted` (bool), `attachment` (null or `{name, type, data}`), `createdAt`, `updatedAt` |

## Setup

### 1. Firebase project
1. Go to <https://console.firebase.google.com> → **Add project**.
2. **Project settings → General → Your apps → Web (`</>`)** → register the app → copy the config values.
3. **Build → Authentication → Get started → Sign-in method → Email/Password → Enable**.
4. **Build → Firestore Database → Create database** (production mode).
5. In the project folder: `cp .env.example .env.local` and paste the config values into it.

### 2. Rules, indexes, first admin, run locally
```bash
npm install
npx firebase login
npx firebase use --add          # pick your project
npm run deploy:rules
npm run deploy:indexes          # indexes take a few minutes to build
npm run dev                     # open http://localhost:5173
```
1. Create an account in the app (e.g. `demo_admin`). This is your first user.
2. Make it admin: Firebase console → Firestore → `users` → that document → set `role` to `admin`. (The console bypasses rules; the app cannot do this.)
3. Open **Settings → Add sample notes** to write fictional demo records.

### 3. Deploy to Vercel
1. Push to GitHub:
   ```bash
   git init && git add . && git commit -m "Notes app"
   git branch -M main
   git remote add origin https://github.com/YOUR_NAME/notes-app.git
   git push -u origin main
   ```
2. <https://vercel.com> → **Add New → Project** → import the repo.
3. Framework: **Vite**. Build command: `npm run build`. Output directory: `dist`.
4. **Settings → Environment Variables**: add all six `VITE_FIREBASE_*` values (same as `.env.local`) for Production.
5. **Settings → Git → Production Branch = `main`**, then deploy.
6. Firebase console → Authentication → Settings → **Authorized domains** → add your `*.vercel.app` domain.

### 4. Verify
- **Login**: sign out, sign in with your username and password; your notes are still there.
- **Allowed action**: create a note, move it to the bin, restore it.
- **Denied action**: Settings → **Test denied action**. It tries to set your role to admin and must say "Denied as expected".
- **Push updates live site**: edit the title text in `index.html`, then `git commit -am "test" && git push`. Vercel → Deployments shows a new Production build; refresh the live site to see the change.
- **Later rule/index changes** deploy separately from Vercel: `npm run deploy:rules` and/or `npm run deploy:indexes` (or `npx firebase deploy --only firestore:rules`).

## Notes
- Never commit `.env.local` or any service account JSON (both are in `.gitignore`).
- Username is stored lowercase; letters, numbers and `_` only. Firebase requires 6+ character passwords. There is no password reset because there is no real email.
