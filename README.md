# Multi-Tenant Sunday School Management SaaS (منصة إدارة خدمات مدارس الأحد)

**Live Demo:** [my-environment.vercel.app](https://my-environment.vercel.app/)

---

## Executive Summary

**Multi-Tenant Sunday School Management SaaS** is a cloud-native, Arabic RTL web application and installable Progressive Web App (PWA) designed for Coptic Orthodox Sunday School ministries. It enables an Environment Owner to provision and govern isolated class workspaces for multiple churches and age stages from a centralized console, while empowering Class Leaders, Servants, Students, and Parents with real-time attendance tracking, gamified points, weekly curriculum and 7-segment service scheduling, structured visitation follow-ups, Excel data pipelines, and multi-channel instant messaging.

Built on **React 19**, **TypeScript**, **Tailwind CSS v4**, **Firebase (Firestore & Auth)**, and an **Express / Vercel Serverless** backend, the platform enforces strict multi-tenant data isolation through cryptographic session claim verification and declarative Firestore Security Rules.

---

## Key Features & Functional Workflows

### 1. Environment Owner Console & Multi-Tenant Onboarding
- **Instant Class Provisioning (`OwnerDashboard`, `StageBuilder`):** Create isolated church/class workspaces with custom branding, logo compression, class verse, dynamic grade/stage hierarchies, and auto-generated Head Servant credentials.
- **Applicant Onboarding Pipeline (`LoginPortal`, `ApplicantPortal`):** Prospective class leaders can submit a new service request with proposed church/class details and vision; they receive an applicant portal with live status updates and direct 1:1 onboarding chat with the Environment Owner. One-click approval converts the request into an active workspace.
- **Workspace Lifecycle Controls:** Monitor active/suspended workspaces, inspect any class workspace live as an administrator, toggle suspension status, or perform cascading workspace deletion.
- **Unified Leader Security Hub (`OwnerSecurityHub`):** Manage Environment Owner username/SHA-256 login credentials alongside a global directory of all Head Servants and Assistant Heads—supporting inline username edits, secure temporary password issuance, WhatsApp credential sharing, and cross-workspace account administration.

### 2. Classroom Workspace & Servant Operations
- **Servant Dashboard (`ServantDashboard`):**
  - **Birthday Radar:** Tracks student birthdays occurring today, this month, or across the year with direct one-tap WhatsApp greeting links.
  - **Bulk Attendance & Points:** Record Sunday School and Liturgy/Mass attendance per grade and award or deduct gamified points with reasons that automatically recalculate attendance rates and points history.
  - **Targeted Announcements:** Publish urgent or standard notices scoped to all members, students only, or servants only.
  - **Excel Attendance Export:** Export filtered attendance reports by grade and session type (`.xlsx`) via SheetJS (`xlsx`).
- **Student Directory & Excel Pipelines (`MakhdoumeenTab`):**
  - Filter students by grade, gender, or search query, and manage rich student cards with evaluation metrics, parent contacts, and WhatsApp links.
  - **Spreadsheet Import:** Parse `.xlsx` / `.csv` files client-side with duplicate detection and automatic student login account creation.
  - **Batch Operations:** Promote grades across stages, reset points for a new term, or clean up graduated cohorts.

### 3. Curriculum & 7-Segment Visitation Scheduling
- **Weekly Multi-Stage Schedules (`SchedulesAndVisitationTab`):** Plan weekly lessons, memory verses, and primary/backup teachers independently for every stage in the workspace, swap teacher assignments, and prune expired dates.
- **7-Segment Service Delegation:** Assign primary and backup servants across the 7 liturgical/service segments (*Opening Prayer, Hymns, Coptic, Rites, Behavior, Weekly Readings, Visitation Review*).
- **Visitation Follow-Up Board:** Track weekly follow-up statuses (`pending`, `called`, `visited`, `no_answer`, `special_care`), assign students manually or in bulk, and auto-distribute uncovered students evenly across active servants.

### 4. Student & Parent Portal
- **Golden Shield Progress (`StudentPortal`):** Displays the student's progress toward the 300-point Golden Shield target, earned badges, evaluation breakdown (*Memory Verse, Bible Quiz, Behavior, Attendance Rate*), and recent attendance/points ledgers.
- **Upcoming Lesson Preview:** Automatically matches the next scheduled lesson, memory verse, and teacher for the student's grade.
- **Profile Change Requests:** Students/parents submit structured change requests (`changeRequests`) for phone numbers, address, birth date, or name, which leadership reviews and approves/rejects in `LeadershipAndSecurityTab`.

### 5. Real-Time Unified Chat Hub
- **Scoped Messaging (`UnifiedChatHub`):**
  - **Global Leaders Broadcast (`global_leaders`):** Read-only announcement channel for Head Servants, authored exclusively by the Environment Owner.
  - **Custom Leader Groups:** Environment Owner can create, rename, delete, and manage membership of targeted group channels.
  - **Direct Onboarding & Support Threads:** 1:1 channels connecting the Environment Owner with Head Servants (`direct`) or pending applicants (`applicant_direct`).
  - **Workspace Internal Chat (`ws_chat_{workspaceId}`):** Private coordination room exclusively for a class's leadership and servants.

### 6. Mobile-First Arabic RTL PWA
- **Installable Standalone App (`public/manifest.json`, `public/sw.js`, `PWAInstallBanner`, `usePWAInstall`):** Configured for `dir="rtl"` and `lang="ar"` with custom SVG/PNG icons, offline indicator, service worker caching, native install prompt handling on Android/Desktop, and a guided Safari "Add to Home Screen" modal for iOS.

---

## System Architecture & Security

### Role-Based Access Control (RBAC)
The platform enforces a 6-tier role model across both UI routing and Firestore Security Rules:

| Role | Scope | Primary Capabilities |
| :--- | :--- | :--- |
| `environment_owner` | Global | Full platform control, workspace provisioning/suspension/deletion, applicant approvals, owner/leader credential management, broadcast & group chat admin. |
| `applicant` | Pre-Tenant | Track class creation request status and message the Environment Owner directly. |
| `head_servant` | Workspace | Full workspace administration, leadership & servant accounts, branding/stage settings, approvals, schedules, visitation, internal & owner chat. |
| `assistant_head` | Workspace | Co-administrative access to students, accounts, schedules, visitation, approvals, and internal chat. |
| `servant` | Workspace | Student directory, attendance, points, schedules, visitation updates, self-profile editing, and internal team chat. |
| `student` | Self-Scoped | Read-only access to personal profile, attendance/points history, grade lessons, student announcements, and submitting change requests. |

### Authentication & Cryptographic Claim Binding
- **Dual Environment Owner Auth:** Supports verified Google Sign-In (`email_verified == true` check in Firestore rules & backend ID token lookup) as well as salted SHA-256 Username/Password authentication validated against `/system_config/owner_credentials`.
- **Anonymous Multi-Device Workspace Auth (`firestoreService.ts`):** Workspace users and applicants authenticate via Firebase Anonymous Auth using credentials stored as salted SHA-256 hashes in `/loginDirectory/{loginKey}`. Upon login, the client writes `/activeSessions/{uid}` and `/workspaces/{workspaceId}/members/{uid}` containing a deterministic `claimProof`. Firestore rules validate `sha256(claimProof) == loginDirectory/{loginKey}.claimVerifier` via `getAfter()` / `existsAfter()` before permitting role binding, preventing privilege escalation.
- **Forced & Self-Service Password Lifecycle:** Accounts provisioned with temporary passwords trigger a mandatory personal password update modal (`mustChangePassword`) before workspace listeners attach, atomically rotating `salt`, `passwordHash`, `claimVerifier`, `phoneProofVerifier`, and active session/member claims. Self-service password recovery validates against `phoneProofVerifier`.

### Database Schema & Multi-Tenant Isolation
- **Firestore Collections (`firebase-blueprint.json`, `firestore.rules`, `security_spec.md`):**
  - `/system_config/{configId}` — Owner credential verifier and platform config.
  - `/loginDirectory/{loginKey}` — Case-sensitive salted credential lookup (`allow list: if false` to prevent enumeration, zero raw PII).
  - `/activeSessions/{uid}` — Active device UID-to-user session bindings.
  - `/globalUsers/{userId}` & `/globalUsers/{userId}/private/{docId}` — Global user routing records with isolated PII/password hashes.
  - `/workspaces/{workspaceId}` — Isolated tenant roots with subcollections: `members`, `accounts`, `students`, `servants`, `monthlySchedules`, `visitationSchedules`, `announcements`, `changeRequests`, and `servantLogs`.
  - `/environmentChat/{channelId}` & `/environmentChat/{channelId}/messages/{messageId}` — Broadcast, custom group, direct, applicant, and workspace-internal chat streams.
- **Security Hardening:** Strict `hasOnly(...)` field whitelists, regex path ID validation (`^[a-zA-Z0-9_\-]+$`), immutable `workspaceId`/`createdAt` fields, membership fallback checks via `activeSessions`, and an automated listener readiness gate (`subscribeWorkspaceBundle`) ensuring session and workspace membership documents exist before attaching real-time `onSnapshot` listeners. Security rule compliance is verified with `@firebase/eslint-plugin-security-rules` and documented against the 12 test cases in `firestore.rules.test.ts`.

### State Management & Hybrid Backend Structure
- **Client State (`src/App.tsx`, `WorkspaceShell.tsx`):** Real-time reactive state powered by Firebase Auth (`onAuthStateChanged`) and Firestore `onSnapshot` subscriptions (`subscribeWorkspaceBundle`, `subscribeChatChannels`, `subscribeChannelMessages`, `subscribeOwnerWorkspaces`, `subscribeOwnerApplicants`).
- **Express & Vercel Serverless (`server.ts`, `api/index.ts`, `vercel.json`):**
  - Exports a modular `createApp()` Express application mounted at `/api/*` for Vercel serverless (`api/index.ts`) while running local Vite middleware + Express on port `3000` when `!process.env.VERCEL`.
  - Exposes `/api/health` (`{ ok: true, mode: 'firebase' }`); all legacy REST API endpoints (`/api/auth/*`, `/api/owner/*`, `/api/chat/*`, `/api/workspaces/*`) have been retired and return `410 Gone` because the platform operates directly via Firebase Firestore.

---

## Tech Stack

- **Frontend:** React 19, TypeScript, Vite 8
- **Styling & Animation:** Tailwind CSS v4 (`@tailwindcss/vite`), Cairo & IBM Plex Mono typography, `lucide-react`, `motion`
- **Backend & Real-Time Data:** Firebase v13 (Firestore & Firebase Authentication), Express 4, `tsx`, `dotenv`
- **Data Processing & Utilities:** `xlsx` (SheetJS Excel/CSV import & export), Web Crypto API (`SHA-256`), Service Worker & Web App Manifest (PWA)
- **Security & Tooling:** ESLint 10, `@firebase/eslint-plugin-security-rules`, `@google/genai` (server-side SDK dependency), Vercel Serverless Functions

---

## Getting Started / Local Setup

### Prerequisites
- **Node.js** v20+ (with `npm`)
- A **Firebase project** with **Firestore** and **Firebase Authentication** (Google & Anonymous providers enabled) configured in `firebase-applet-config.json`

### 1. Install Dependencies
```bash
npm install
```

### 2. Configure Environment Variables
Copy `.env.example` to `.env` and populate values as needed (never commit real secrets):

```bash
cp .env.example .env
```

Variables defined in `.env.example`:
- `GEMINI_API_KEY` — API key for server-side Gemini integration capabilities.
- `APP_URL` — Public base URL where the application is hosted.
- `SESSION_SECRET` — HMAC-SHA256 signing key (16+ characters recommended; auto-derived in development if unset).

### 3. Available Scripts

| Command | Description |
| :--- | :--- |
| `npm run dev` | Starts the Express + Vite development server (`tsx server.ts`) on port `3000`. |
| `npm run build` | Builds the production SPA bundle into `dist/`. |
| `npm start` | Starts the production Node server (`tsx server.ts`). |
| `npm run preview` | Previews the built Vite output locally. |
| `npm run lint` | Runs TypeScript type-checking (`tsc --noEmit`). |
| `npm run lint:rules` | Validates Firestore Security Rules with `@firebase/eslint-plugin-security-rules`. |
| `npm run clean` | Removes `dist` and `server.js` build artifacts. |

### 4. Deployment (Vercel)
`vercel.json` routes `/api/*` requests to `api/index.ts` (wrapping `createApp()` from `server.ts`) and serves the built SPA fallback via `/index.html`. Only `/api/health` (`{ ok: true, mode: 'firebase' }`) is active; legacy `/api/*` REST routes are retired and return `410 Gone`, as all application data and auth flows operate directly through Firebase Firestore and Firebase Authentication. Ensure your Firebase configuration (`firebase-applet-config.json`) and any required environment variables (`APP_URL`, `GEMINI_API_KEY`) are set in your Vercel project settings before deploying.

---

## SECURITY_NOTE

The current multi-device login and self-service phone password reset flows validate credentials client-side using salted **PBKDF2-HMAC-SHA-512** (120,000 iterations) verifiers stored in `/loginDirectory/{loginKey}` and `/system_config/owner_credentials`. Legacy REST API routes (`/api/auth/*`, `/api/owner/*`, `/api/chat/*`, `/api/workspaces/*`) have been retired in favor of direct Firestore access protected by Security Rules (`410 Gone` on `/api/*`).

**Known Architectural Limitation:** Because authentication currently runs from the browser without a custom server-side auth layer (Firebase Cloud Functions / Admin SDK), signed-in anonymous clients can read `/loginDirectory/{loginKey}` (exact document `get` only; `list` is disabled) and `/system_config/owner_credentials` to verify passwords, and unauthenticated phone-based reset has no server-side rate limiting. For full zero-exposure credential verification, server-side rate limiting, and instant remote session revocation, migrate password sign-in and password reset to **Firebase Authentication (Email/Password)** or **Cloud Functions with the Firebase Admin SDK**.

