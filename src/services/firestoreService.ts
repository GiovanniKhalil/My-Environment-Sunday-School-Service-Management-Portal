import type { User } from 'firebase/auth';
import {
  arrayRemove,
  arrayUnion,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  increment,
  orderBy,
  query,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  onSnapshot,
  type DocumentReference,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  auth,
  db,
  ensureAnonymousFirebaseAuth,
  ensureSilentCloudSessionReady,
  handleFirestoreError,
  logFirestoreError,
  OperationType,
  signInOwnerWithGoogle,
  signOutFirebase,
} from '../firebase';
import type {
  AccountStatus,
  ActionPreset,
  ActiveSession,
  Announcement,
  AnnouncementTarget,
  AttendanceRecord,
  ChangeRequest,
  EnvironmentChatChannel,
  EnvironmentChatMessage,
  Gender,
  GlobalUser,
  HeadServantSummary,
  LoginDirectoryEntry,
  MonthlySchedule,
  ScheduleSegmentConfig,
  Servant,
  ServantLog,
  SessionUser,
  Student,
  UserRole,
  VisitationRecord,
  VisitationStatus,
  Workspace,
  WorkspaceAccount,
  WorkspaceBundle,
  WorkspaceStage,
  WorkspaceStatus,
} from '../types';
import { formatLiveArabicDate, getLocalIsoDate, type ImportedStudentRow } from '../utils/api';

export const OWNER_EMAIL = 'jovanni.ayman@gmail.com';
export const DEFAULT_WORKSPACE_VERSE =
  '«اخْدِمُوا الرَّبَّ بِفَرَحٍ، ادْخُلُوا إِلَى حَضْرَتِهِ بِتَرَنُّمٍ» (مز ١٠٠: ٢)';

export function sanitizeId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

export function toLoginKey(username: string): string {
  const bytes = new TextEncoder().encode(username.trim());
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const base64url = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  return `u_${base64url}`;
}

export function randomSalt(byteLength = 16): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

const PASSWORD_HASH_PREFIX = 'v2';
const PASSWORD_HASH_ITERATIONS = 120000;

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function derivePasswordHash(
  password: string,
  salt: string,
  iterations = PASSWORD_HASH_ITERATIONS
): Promise<string> {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: enc.encode(`kdm:${salt}`),
      iterations,
      hash: 'SHA-512',
    },
    keyMaterial,
    256
  );
  const hex = Array.from(new Uint8Array(derivedBits), (b) => b.toString(16).padStart(2, '0')).join(
    ''
  );
  return `${PASSWORD_HASH_PREFIX}$${iterations}$${hex}`;
}

export async function verifyStoredPasswordHash(
  password: string,
  salt: string,
  storedHash: string
): Promise<{ valid: boolean; needsUpgrade: boolean }> {
  if (!storedHash || !salt) return { valid: false, needsUpgrade: false };
  if (storedHash.startsWith(`${PASSWORD_HASH_PREFIX}$`)) {
    const parts = storedHash.split('$');
    const parsedIterations = Number(parts[1]);
    if (
      parts.length === 3 &&
      Number.isInteger(parsedIterations) &&
      parsedIterations >= 10000 &&
      parsedIterations <= 1000000
    ) {
      const candidate = await derivePasswordHash(password, salt, parsedIterations);
      const valid = timingSafeEqual(candidate, storedHash);
      return { valid, needsUpgrade: valid && parsedIterations < PASSWORD_HASH_ITERATIONS };
    }
    return { valid: false, needsUpgrade: false };
  }
  const legacyCandidate = await sha256Hex(`${salt}:${password}`);
  const valid = timingSafeEqual(legacyCandidate, storedHash);
  return { valid, needsUpgrade: valid };
}

export function generateSecureTempPassword(length = 8): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnpqrstuvwxyz';
  const digits = '23456789';
  const all = upper + lower + digits;
  const bytes = new Uint8Array(Math.max(6, length));
  crypto.getRandomValues(bytes);
  const chars = [
    upper[bytes[0] % upper.length],
    lower[bytes[1] % lower.length],
    digits[bytes[2] % digits.length],
    digits[bytes[3] % digits.length],
  ];
  for (let i = 4; i < bytes.length; i++) {
    chars.push(all[bytes[i] % all.length]);
  }
  return chars.join('');
}

export function normalizePhone(phone: string): string {
  const digits = (phone || '').replace(/\D+/g, '');
  return digits.length >= 4 ? digits : (phone || '').trim();
}

export async function derivePhoneProof(salt: string, normPhone: string): Promise<string> {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(normPhone),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: enc.encode(`kdm-phone:${salt}`),
      iterations: PASSWORD_HASH_ITERATIONS,
      hash: 'SHA-512',
    },
    keyMaterial,
    256
  );
  return Array.from(new Uint8Array(derivedBits), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function computeCredentialHashes(
  password: string,
  userId: string,
  phone: string,
  existingSalt?: string
): Promise<{
  salt: string;
  passwordHash: string;
  claimProof: string;
  claimVerifier: string;
  phoneProofVerifier: string;
}> {
  const salt = existingSalt || randomSalt();
  const passwordHash = await derivePasswordHash(password, salt);
  const claimProof = await sha256Hex(`${salt}:${password}:claim:${userId}`);
  const claimVerifier = await sha256Hex(claimProof);
  const normPhone = normalizePhone(phone);
  const phoneProofVerifier = normPhone
    ? await sha256Hex(await derivePhoneProof(salt, normPhone))
    : '';
  return { salt, passwordHash, claimProof, claimVerifier, phoneProofVerifier };
}

type BatchOp =
  | { type: 'set'; ref: DocumentReference; data: Record<string, unknown> }
  | { type: 'update'; ref: DocumentReference; data: Record<string, unknown> }
  | { type: 'delete'; ref: DocumentReference };

async function commitBatchOps(ops: BatchOp[], chunkSize = 400): Promise<void> {
  const totalChunks = Math.ceil(ops.length / chunkSize);
  for (let i = 0; i < ops.length; i += chunkSize) {
    const chunkIndex = Math.floor(i / chunkSize) + 1;
    const chunk = ops.slice(i, i + chunkSize);
    const batch = writeBatch(db);
    for (const op of chunk) {
      if (op.type === 'set') batch.set(op.ref, op.data);
      else if (op.type === 'update') batch.update(op.ref, op.data);
      else batch.delete(op.ref);
    }
    try {
      await batch.commit();
    } catch (err) {
      const baseMsg = err instanceof Error ? err.message : String(err);
      throw new Error(
        `فشل حفظ الدفعة ${chunkIndex} من ${totalChunks} (${chunk.length} عملية): ${baseMsg}`
      );
    }
  }
}

function stripUndefined<T extends Record<string, unknown>>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out as T;
}

function buildSessionUserFromParts(
  gUser: Record<string, unknown>,
  privData?: Record<string, unknown>
): SessionUser {
  return {
    id: String(gUser.id || ''),
    username: String(gUser.username || ''),
    role: gUser.role as UserRole,
    workspaceId: String(gUser.workspaceId || ''),
    fullName: String(gUser.fullName || ''),
    phone: String(privData?.phone || ''),
    email: privData?.email ? String(privData.email) : undefined,
    status: (gUser.status as AccountStatus) || 'active',
    mustChangePassword: Boolean(
      gUser.mustChangePassword !== undefined ? gUser.mustChangePassword : privData?.mustChangePassword
    ),
    linkedProfileId: String(gUser.linkedProfileId || privData?.linkedProfileId || gUser.id || ''),
    ownerUid: gUser.ownerUid ? String(gUser.ownerUid) : undefined,
    proposedChurchName: privData?.proposedChurchName ? String(privData.proposedChurchName) : undefined,
    proposedClassName: privData?.proposedClassName ? String(privData.proposedClassName) : undefined,
    proposedStageConfig: privData?.proposedStageConfig ? String(privData.proposedStageConfig) : undefined,
    serviceVision: privData?.serviceVision ? String(privData.serviceVision) : undefined,
    approvedWorkspaceId: gUser.approvedWorkspaceId ? String(gUser.approvedWorkspaceId) : undefined,
    createdAt: String(gUser.createdAt || ''),
    updatedAt: String(gUser.updatedAt || gUser.createdAt || ''),
  };
}

// ============================================================================
// AUTHENTICATION, BOOTSTRAP & SESSION RESTORATION
// ============================================================================

export async function ensureOwnerBootstrapInFirestore(firebaseUser: User): Promise<SessionUser> {
  const nowIso = new Date().toISOString();
  const ownerRef = doc(db, 'globalUsers', 'owner_root');
  const ownerPrivRef = doc(db, 'globalUsers', 'owner_root', 'private', 'info');
  const broadcastRef = doc(db, 'environmentChat', 'global_leaders');

  let existingOwner: Record<string, unknown> | undefined;
  try {
    const snap = await getDoc(ownerRef);
    if (snap.exists()) existingOwner = snap.data() as Record<string, unknown>;
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, 'globalUsers/owner_root');
  }

  const displayName =
    firebaseUser.displayName && firebaseUser.displayName.trim()
      ? firebaseUser.displayName.trim()
      : String(existingOwner?.fullName || 'صاحب الـ Environment');

  if (!existingOwner) {
    try {
      const batch = writeBatch(db);
      batch.set(ownerRef, {
        id: 'owner_root',
        username: 'owner',
        role: 'environment_owner',
        workspaceId: '',
        fullName: displayName,
        status: 'active',
        mustChangePassword: false,
        linkedProfileId: 'owner_root',
        ownerUid: firebaseUser.uid,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      batch.set(ownerPrivRef, {
        userId: 'owner_root',
        phone: '',
        email: OWNER_EMAIL,
        mustChangePassword: false,
        linkedProfileId: 'owner_root',
      });
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'globalUsers/owner_root');
    }
  }

  try {
    const broadcastSnap = await getDoc(broadcastRef);
    if (!broadcastSnap.exists()) {
      const welcomeMsgId = 'msg_welcome_global';
      const batch = writeBatch(db);
      batch.set(broadcastRef, {
        id: 'global_leaders',
        type: 'group',
        title: 'إشعارات وتنبيهات المنصة',
        isBroadcast: true,
        isCustomGroup: false,
        createdBy: 'owner_root',
        createdAt: nowIso,
        lastMessage: 'قناة الإشعارات والتنبيهات الرسمية لإدارة المنصة إلى أمناء الفصول.',
        lastMessageAt: nowIso,
      });
      batch.set(doc(db, 'environmentChat', 'global_leaders', 'messages', welcomeMsgId), {
        id: welcomeMsgId,
        channelId: 'global_leaders',
        senderUid: firebaseUser.uid,
        senderId: 'owner_root',
        senderName: displayName,
        senderRole: 'environment_owner',
        senderWorkspaceName: 'الإدارة المركزية للمنصة',
        text: 'سلام ونعمة لكم جميعاً أمناء الفصول. هذه القناة مخصصة لإشعارات وتنبيهات إدارة المنصة.',
        createdAt: nowIso,
        isSystem: true,
      });
      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'environmentChat/global_leaders');
  }

  return {
    id: 'owner_root',
    username: 'owner',
    role: 'environment_owner',
    workspaceId: '',
    fullName: displayName,
    phone: '',
    email: OWNER_EMAIL,
    status: 'active',
    mustChangePassword: false,
    linkedProfileId: 'owner_root',
    ownerUid: firebaseUser.uid,
    createdAt: String(existingOwner?.createdAt || nowIso),
    updatedAt: nowIso,
  };
}

export async function loginWithGoogleOwner(): Promise<SessionUser> {
  const { user, email } = await signInOwnerWithGoogle();
  if (!email || email.toLowerCase() !== OWNER_EMAIL.toLowerCase() || !user.emailVerified) {
    await signOutFirebase();
    throw new Error('هذا البريد الإلكتروني غير مصرح له بالدخول كصاحب الـ Environment.');
  }
  return ensureOwnerBootstrapInFirestore(user);
}

export interface OwnerCredentialsDoc {
  username: string;
  salt: string;
  passwordHash: string;
  claimVerifier: string;
  updatedAt: string;
}

export async function getOwnerCredentialsInFirestore(): Promise<{
  username: string;
  hasPassword: boolean;
}> {
  try {
    const snap = await getDoc(doc(db, 'system_config', 'owner_credentials'));
    if (!snap.exists()) {
      return { username: 'owner', hasPassword: false };
    }
    const data = snap.data() as OwnerCredentialsDoc;
    return {
      username: data.username || 'owner',
      hasPassword: Boolean(data.passwordHash && data.salt),
    };
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code === 'not-found') {
      return { username: 'owner', hasPassword: false };
    }
    throw err;
  }
}

export async function updateOwnerCredentialsInFirestore(
  username: string,
  password: string
): Promise<void> {
  const cleanUser = username.trim();
  const cleanPass = String(password || '').trim();
  if (!cleanUser || cleanPass.length < 8) {
    throw new Error('يرجى إدخال اسم مستخدم صحيح وكلمة مرور (8 أحرف فأكثر).');
  }

  const salt = randomSalt();
  const passwordHash = await derivePasswordHash(cleanPass, salt);
  const claimProof = await sha256Hex(`${salt}:${cleanPass}:claim:owner_root`);
  const claimVerifier = await sha256Hex(claimProof);
  const nowIso = new Date().toISOString();

  try {
    await setDoc(doc(db, 'system_config', 'owner_credentials'), {
      username: cleanUser,
      salt,
      passwordHash,
      claimVerifier,
      updatedAt: nowIso,
    });
    await updateDoc(doc(db, 'globalUsers', 'owner_root'), {
      username: cleanUser,
      updatedAt: nowIso,
    }).catch(() => {});
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'system_config/owner_credentials');
  }
}

export async function loginOwnerWithUsernamePasswordInFirestore(
  username: string,
  password: string
): Promise<SessionUser> {
  const cleanUser = username.trim();
  const cleanPass = String(password || '');
  if (!cleanUser || !cleanPass) {
    throw new Error('يرجى إدخال اسم المستخدم وكلمة المرور لصاحب المنصة.');
  }

  await ensureSilentCloudSessionReady();
  await ensureAnonymousFirebaseAuth();

  let credsDoc: OwnerCredentialsDoc | null = null;
  try {
    const snap = await getDoc(doc(db, 'system_config', 'owner_credentials'));
    if (!snap.exists()) {
      throw new Error(
        'لم يتم تعيين اسم مستخدم أو كلمة مرور لصاحب المنصة بعد. يرجى الدخول عبر حساب Google أولاً.'
      );
    }
    credsDoc = snap.data() as OwnerCredentialsDoc;
  } catch (err) {
    if (err instanceof Error && err.message.includes('لم يتم تعيين')) throw err;
    handleFirestoreError(err, OperationType.GET, 'system_config/owner_credentials');
  }

  if (!credsDoc || credsDoc.username !== cleanUser) {
    throw new Error('اسم المستخدم أو كلمة المرور غير صحيحة.');
  }

  const { valid: isOwnerPassValid, needsUpgrade: ownerNeedsUpgrade } =
    await verifyStoredPasswordHash(cleanPass, credsDoc.salt, credsDoc.passwordHash);
  if (!isOwnerPassValid) {
    throw new Error('اسم المستخدم أو كلمة المرور غير صحيحة.');
  }

  const fbUser = await ensureAnonymousFirebaseAuth();
  const nowIso = new Date().toISOString();
  const claimProof = await sha256Hex(`${credsDoc.salt}:${cleanPass}:claim:owner_root`);

  try {
    await setDoc(doc(db, 'activeSessions', fbUser.uid), {
      uid: fbUser.uid,
      userId: 'owner_root',
      loginKey: 'owner',
      role: 'environment_owner',
      workspaceId: '',
      fullName: credsDoc.username || 'صاحب المنصة',
      linkedProfileId: 'owner_root',
      claimProof,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `activeSessions/${fbUser.uid}`);
  }

  if (ownerNeedsUpgrade) {
    derivePasswordHash(cleanPass, credsDoc.salt)
      .then((upgradedHash) =>
        updateDoc(doc(db, 'system_config', 'owner_credentials'), {
          passwordHash: upgradedHash,
          updatedAt: nowIso,
        })
      )
      .catch(() => {});
  }

  return ensureOwnerBootstrapInFirestore(fbUser);
}

export async function restoreSessionFromFirebaseAuth(
  firebaseUser: User | null
): Promise<{ user: SessionUser | null; workspace: Workspace | null; notice?: string }> {
  if (!firebaseUser) {
    return { user: null, workspace: null };
  }

  if (!firebaseUser.isAnonymous) {
    if (
      firebaseUser.email?.toLowerCase() === OWNER_EMAIL.toLowerCase() &&
      firebaseUser.emailVerified
    ) {
      const ownerUser = await ensureOwnerBootstrapInFirestore(firebaseUser);
      return { user: ownerUser, workspace: null };
    }
    await signOutFirebase();
    return { user: null, workspace: null };
  }

  // Anonymous user: restore from activeSessions/{uid}
  const sessionPath = `activeSessions/${firebaseUser.uid}`;
  let sessionData: ActiveSession | null = null;
  try {
    const snap = await getDoc(doc(db, 'activeSessions', firebaseUser.uid));
    if (!snap.exists()) return { user: null, workspace: null };
    sessionData = snap.data() as ActiveSession;
  } catch {
    return { user: null, workspace: null };
  }

  let gUserData: Record<string, unknown> | undefined;
  let privData: Record<string, unknown> | undefined;
  try {
    const [gSnap, pSnap] = await Promise.all([
      getDoc(doc(db, 'globalUsers', sessionData.userId)),
      getDoc(doc(db, 'globalUsers', sessionData.userId, 'private', 'info')),
    ]);
    if (!gSnap.exists()) return { user: null, workspace: null };
    gUserData = gSnap.data() as Record<string, unknown>;
    if (pSnap.exists()) privData = pSnap.data() as Record<string, unknown>;
  } catch {
    return { user: null, workspace: null };
  }

  const user = buildSessionUserFromParts(gUserData, privData);
  if (user.status === 'suspended' || user.status === 'rejected') {
    await logoutFromFirestore(user);
    return { user: null, workspace: null };
  }

  // Ensure workspace member binding exists and matches active session claims
  if (user.workspaceId) {
    try {
      const memberRef = doc(db, 'workspaces', user.workspaceId, 'members', firebaseUser.uid);
      const memberSnap = await getDoc(memberRef);
      const existingMember = memberSnap.exists()
        ? (memberSnap.data() as Record<string, unknown>)
        : null;
      const targetLinkedId = user.linkedProfileId || user.id;
      const needsSync =
        !existingMember ||
        existingMember.role !== user.role ||
        existingMember.linkedProfileId !== targetLinkedId ||
        existingMember.userId !== user.id ||
        existingMember.loginKey !== sessionData.loginKey ||
        existingMember.claimProof !== sessionData.claimProof;
      if (needsSync) {
        await setDoc(memberRef, {
          uid: firebaseUser.uid,
          workspaceId: user.workspaceId,
          role: user.role,
          linkedProfileId: targetLinkedId,
          userId: user.id,
          loginKey: sessionData.loginKey,
          claimProof: sessionData.claimProof,
          createdAt: String(existingMember?.createdAt || new Date().toISOString()),
        });
      }
      const wsSnap = await getDoc(doc(db, 'workspaces', user.workspaceId));
      if (!wsSnap.exists()) return { user: null, workspace: null };
      const ws = wsSnap.data() as Workspace;
      if (ws.status !== 'active') {
        await logoutFromFirestore(user);
        return { user: null, workspace: null };
      }
      return { user, workspace: ws };
    } catch {
      // Stale session or claimProof mismatch (e.g., applicant approved with new temp password)
      const wasApprovedApplicant =
        sessionData.role === 'applicant' && user.role !== 'applicant';
      await logoutFromFirestore(user).catch(() => {});
      return {
        user: null,
        workspace: null,
        notice: wasApprovedApplicant
          ? 'تم اعتماد وتفعيل حسابك كأمين فصل بنجاح! يرجى تسجيل الدخول الآن باستخدام اسم المستخدم وكلمة المرور المؤقتة الجديدة التي أرسلها لك صاحب المنصة.'
          : 'انتهت صلاحية الجلسة الحالية أو تم تحديث بيانات حسابك. يرجى تسجيل الدخول مرة أخرى.',
      };
    }
  }

  return { user, workspace: null };
}

export async function loginWithCredentials(
  username: string,
  password: string
): Promise<{ user: SessionUser; workspace: Workspace | null }> {
  const cleanUsername = username.trim();
  const cleanPassword = String(password || '');
  if (!cleanUsername || !cleanPassword) {
    throw new Error('يرجى إدخال اسم المستخدم وكلمة المرور.');
  }

  await ensureSilentCloudSessionReady();
  const fbUser = await ensureAnonymousFirebaseAuth();
  const loginKey = toLoginKey(cleanUsername);
  const dirRef = doc(db, 'loginDirectory', loginKey);

  let entry: LoginDirectoryEntry | null = null;
  try {
    const snap = await getDoc(dirRef);
    if (!snap.exists()) {
      throw new Error('بيانات الدخول غير صحيحة أو لم يتم تعيين كلمة مرور للحساب بعد.');
    }
    entry = snap.data() as LoginDirectoryEntry;
  } catch (err) {
    if (err instanceof Error && err.message.includes('بيانات الدخول')) throw err;
    handleFirestoreError(err, OperationType.GET, `loginDirectory/${loginKey}`);
  }

  if (!entry || entry.username !== cleanUsername || !entry.passwordHash || !entry.salt) {
    throw new Error('بيانات الدخول غير صحيحة أو لم يتم تعيين كلمة مرور للحساب بعد.');
  }

  const { valid: isPassValid, needsUpgrade } = await verifyStoredPasswordHash(
    cleanPassword,
    entry.salt,
    entry.passwordHash
  );
  if (!isPassValid) {
    throw new Error('اسم المستخدم أو كلمة المرور غير صحيحة.');
  }

  if (entry.status === 'suspended' || entry.status === 'rejected') {
    throw new Error('تم تعليق هذا الحساب. تواصل مع أمين الفصل أو إدارة المنصة.');
  }

  const claimProof = await sha256Hex(`${entry.salt}:${cleanPassword}:claim:${entry.userId}`);
  const nowIso = new Date().toISOString();

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'activeSessions', fbUser.uid), {
      uid: fbUser.uid,
      userId: entry.userId,
      loginKey,
      role: entry.role,
      workspaceId: entry.workspaceId || '',
      fullName: entry.fullName,
      linkedProfileId: entry.linkedProfileId || entry.userId,
      claimProof,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    if (entry.workspaceId) {
      batch.set(doc(db, 'workspaces', entry.workspaceId, 'members', fbUser.uid), {
        uid: fbUser.uid,
        workspaceId: entry.workspaceId,
        role: entry.role,
        linkedProfileId: entry.linkedProfileId || entry.userId,
        userId: entry.userId,
        loginKey,
        claimProof,
        createdAt: nowIso,
      });
    }
    await batch.commit();
    if (entry.workspaceId) {
      await getDoc(doc(db, 'workspaces', entry.workspaceId, 'members', fbUser.uid));
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `activeSessions/${fbUser.uid}`);
  }

  if (needsUpgrade) {
    const entryRef = entry;
    derivePasswordHash(cleanPassword, entryRef.salt)
      .then((upgradedHash) =>
        Promise.allSettled([
          updateDoc(dirRef, { passwordHash: upgradedHash, updatedAt: nowIso }),
          updateDoc(doc(db, 'globalUsers', entryRef.userId, 'private', 'info'), {
            passwordHash: upgradedHash,
          }),
        ])
      )
      .catch(() => {});
  }

  let workspace: Workspace | null = null;
  if (entry.workspaceId) {
    try {
      const wsSnap = await getDoc(doc(db, 'workspaces', entry.workspaceId));
      if (!wsSnap.exists()) {
        throw new Error('مساحة الخدمة المرتبطة بالحساب غير موجودة.');
      }
      workspace = wsSnap.data() as Workspace;
      if (workspace.status !== 'active') {
        await deleteDoc(doc(db, 'activeSessions', fbUser.uid)).catch(() => {});
        await deleteDoc(doc(db, 'workspaces', entry.workspaceId, 'members', fbUser.uid)).catch(() => {});
        throw new Error('مساحة خدمة هذا الفصل معلقة حالياً من صاحب المنصة.');
      }
    } catch (err) {
      if (
        err instanceof Error &&
        (err.message.includes('معلقة') || err.message.includes('غير موجودة'))
      ) {
        throw err;
      }
      handleFirestoreError(err, OperationType.GET, `workspaces/${entry.workspaceId}`);
    }
  }

  let gUserData: Record<string, unknown> = {};
  let privData: Record<string, unknown> | undefined;
  try {
    const [gSnap, pSnap] = await Promise.all([
      getDoc(doc(db, 'globalUsers', entry.userId)),
      getDoc(doc(db, 'globalUsers', entry.userId, 'private', 'info')),
    ]);
    if (gSnap.exists()) gUserData = gSnap.data() as Record<string, unknown>;
    if (pSnap.exists()) privData = pSnap.data() as Record<string, unknown>;

    // Sync any post-phone-reset credential changes into globalUsers, private/info, and workspace account
    const needsPostResetSync =
      (Object.keys(gUserData).length > 0 &&
        Boolean(gUserData.mustChangePassword) !== Boolean(entry.mustChangePassword)) ||
      (privData &&
        (String(privData.passwordHash || '') !== entry.passwordHash ||
          String(privData.salt || '') !== entry.salt));
    if (needsPostResetSync) {
      const syncBatch = writeBatch(db);
      syncBatch.update(doc(db, 'globalUsers', entry.userId), {
        mustChangePassword: entry.mustChangePassword,
        updatedAt: nowIso,
      });
      if (privData) {
        syncBatch.update(doc(db, 'globalUsers', entry.userId, 'private', 'info'), {
          salt: entry.salt,
          passwordHash: entry.passwordHash,
          mustChangePassword: entry.mustChangePassword,
        });
      }
      if (entry.workspaceId && entry.linkedProfileId) {
        syncBatch.update(
          doc(db, 'workspaces', entry.workspaceId, 'accounts', `acc_${entry.linkedProfileId}`),
          {
            mustChangePassword: entry.mustChangePassword,
            updatedAt: nowIso,
          }
        );
      }
      await syncBatch.commit().catch(() => {});
      gUserData = { ...gUserData, mustChangePassword: entry.mustChangePassword };
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `globalUsers/${entry.userId}`);
  }

  const sessionUser = buildSessionUserFromParts(
    Object.keys(gUserData).length > 0
      ? gUserData
      : {
          id: entry.userId,
          username: entry.username,
          role: entry.role,
          workspaceId: entry.workspaceId,
          fullName: entry.fullName,
          status: entry.status,
          mustChangePassword: entry.mustChangePassword,
          linkedProfileId: entry.linkedProfileId,
          createdAt: entry.createdAt,
          updatedAt: entry.updatedAt,
        },
    privData
  );

  return { user: sessionUser, workspace };
}

export async function registerApplicantInFirestore(regForm: {
  fullName: string;
  phone: string;
  proposedChurchName: string;
  proposedClassName: string;
  proposedStageConfig: string;
  serviceVision: string;
  username: string;
  password: string;
}): Promise<SessionUser> {
  const cleanName = regForm.fullName.trim();
  const cleanPhone = regForm.phone.trim();
  const cleanChurch = regForm.proposedChurchName.trim();
  const cleanClass = regForm.proposedClassName.trim();
  const cleanStage = regForm.proposedStageConfig.trim() || 'مراحل مخصصة';
  const cleanVision = regForm.serviceVision.trim();
  const cleanUsername = regForm.username.trim();
  const cleanPass = String(regForm.password || '');

  if (!cleanName || !cleanPhone || !cleanChurch || !cleanClass || !cleanUsername || cleanPass.length < 6) {
    throw new Error('يرجى استيفاء جميع البيانات المطلوبة وكلمة مرور لا تقل عن 6 أحرف.');
  }

  const fbUser = await ensureAnonymousFirebaseAuth();
  const uid = fbUser.uid;
  const loginKey = toLoginKey(cleanUsername);

  try {
    const existingDir = await getDoc(doc(db, 'loginDirectory', loginKey));
    if (existingDir.exists()) {
      throw new Error('اسم المستخدم محجوز بالفعل.');
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('محجوز')) throw err;
    handleFirestoreError(err, OperationType.GET, `loginDirectory/${loginKey}`);
  }

  const nowIso = new Date().toISOString();
  const creds = await computeCredentialHashes(cleanPass, uid, cleanPhone);
  const channelId = `direct_${uid}`;
  const welcomeMsgId = sanitizeId('msg');
  const welcomeText = `طلب تأسيس غرفة خدمة جديد من ${cleanName} (${cleanChurch} — ${cleanClass}).`;

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'globalUsers', uid), {
      id: uid,
      username: cleanUsername,
      role: 'applicant',
      workspaceId: '',
      fullName: cleanName,
      status: 'pending',
      mustChangePassword: false,
      linkedProfileId: uid,
      ownerUid: uid,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    batch.set(doc(db, 'globalUsers', uid, 'private', 'info'), {
      userId: uid,
      phone: cleanPhone,
      passwordHash: creds.passwordHash,
      salt: creds.salt,
      proposedChurchName: cleanChurch,
      proposedClassName: cleanClass,
      proposedStageConfig: cleanStage,
      serviceVision: cleanVision,
      mustChangePassword: false,
      linkedProfileId: uid,
    });
    batch.set(doc(db, 'loginDirectory', loginKey), {
      loginKey,
      userId: uid,
      username: cleanUsername,
      role: 'applicant',
      workspaceId: '',
      fullName: cleanName,
      status: 'pending',
      mustChangePassword: false,
      linkedProfileId: uid,
      salt: creds.salt,
      passwordHash: creds.passwordHash,
      claimVerifier: creds.claimVerifier,
      phoneProofVerifier: creds.phoneProofVerifier,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    batch.set(doc(db, 'activeSessions', uid), {
      uid,
      userId: uid,
      loginKey,
      role: 'applicant',
      workspaceId: '',
      fullName: cleanName,
      linkedProfileId: uid,
      claimProof: creds.claimProof,
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    batch.set(doc(db, 'environmentChat', channelId), {
      id: channelId,
      type: 'applicant_direct',
      title: `طلب خدمة: ${cleanName} (${cleanChurch})`,
      participantUid: uid,
      participantUserId: uid,
      participantName: cleanName,
      participantRole: 'applicant',
      churchName: cleanChurch,
      className: cleanClass,
      lastMessage: welcomeText,
      lastMessageAt: nowIso,
    });
    batch.set(doc(db, 'environmentChat', channelId, 'messages', welcomeMsgId), {
      id: welcomeMsgId,
      channelId,
      senderUid: uid,
      senderId: uid,
      senderName: cleanName,
      senderRole: 'applicant',
      senderWorkspaceName: `${cleanChurch} — ${cleanClass}`,
      text: welcomeText,
      createdAt: nowIso,
      isSystem: true,
    });
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `globalUsers/${uid}`);
  }

  return {
    id: uid,
    username: cleanUsername,
    role: 'applicant',
    workspaceId: '',
    fullName: cleanName,
    phone: cleanPhone,
    status: 'pending',
    mustChangePassword: false,
    linkedProfileId: uid,
    ownerUid: uid,
    proposedChurchName: cleanChurch,
    proposedClassName: cleanClass,
    proposedStageConfig: cleanStage,
    serviceVision: cleanVision,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

export async function resetPasswordWithPhoneInFirestore(
  username: string,
  phone: string,
  newPassword: string
): Promise<void> {
  const cleanUsername = username.trim();
  const cleanPhone = normalizePhone(phone);
  const cleanPass = String(newPassword || '');
  if (!cleanUsername || !cleanPhone || cleanPass.length < 6) {
    throw new Error('يرجى إدخال اسم المستخدم ورقم الهاتف وكلمة مرور جديدة (6 أحرف فأكثر).');
  }

  await ensureSilentCloudSessionReady();
  await ensureAnonymousFirebaseAuth();
  const loginKey = toLoginKey(cleanUsername);
  const dirRef = doc(db, 'loginDirectory', loginKey);

  let entry: LoginDirectoryEntry | null = null;
  try {
    const snap = await getDoc(dirRef);
    if (!snap.exists()) {
      throw new Error('لم يتم العثور على حساب مطابق لاسم المستخدم.');
    }
    entry = snap.data() as LoginDirectoryEntry;
  } catch (err) {
    if (err instanceof Error && err.message.includes('لم يتم العثور')) throw err;
    handleFirestoreError(err, OperationType.GET, `loginDirectory/${loginKey}`);
  }

  if (!entry || entry.username !== cleanUsername) {
    throw new Error('لم يتم العثور على حساب مطابق لاسم المستخدم.');
  }

  const pbkdf2Proof = await derivePhoneProof(entry.salt, cleanPhone);
  const pbkdf2Verifier = await sha256Hex(pbkdf2Proof);
  let matchedProof = '';
  if (entry.phoneProofVerifier && timingSafeEqual(pbkdf2Verifier, entry.phoneProofVerifier)) {
    matchedProof = pbkdf2Proof;
  } else {
    const legacyProof = await sha256Hex(`${entry.salt}:${cleanPhone}:phone-proof`);
    const legacyVerifier = await sha256Hex(legacyProof);
    if (entry.phoneProofVerifier && timingSafeEqual(legacyVerifier, entry.phoneProofVerifier)) {
      matchedProof = legacyProof;
    }
  }
  if (!matchedProof) {
    throw new Error('رقم الهاتف غير مطابق للمسجل بالحساب.');
  }

  const nextCreds = await computeCredentialHashes(cleanPass, entry.userId, cleanPhone);
  const nowIso = new Date().toISOString();

  try {
    await updateDoc(dirRef, {
      salt: nextCreds.salt,
      passwordHash: nextCreds.passwordHash,
      claimVerifier: nextCreds.claimVerifier,
      phoneProofVerifier: nextCreds.phoneProofVerifier,
      lastResetProof: matchedProof,
      mustChangePassword: false,
      updatedAt: nowIso,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `loginDirectory/${loginKey}`);
  }
}

export async function changeOwnPasswordInFirestore(
  currentUser: SessionUser,
  newPassword: string
): Promise<SessionUser> {
  const cleanPass = String(newPassword || '');
  if (cleanPass.length < 6) {
    throw new Error('كلمة المرور الجديدة يجب أن تكون 6 أحرف على الأقل.');
  }

  const fbUser = auth.currentUser;
  if (!fbUser) throw new Error('الجلسة غير نشطة.');

  const loginKey = toLoginKey(currentUser.username);
  const nowIso = new Date().toISOString();

  // Preserve phone for reset verifier if currentUser.phone is missing in session memory
  let resolvedPhone = currentUser.phone || '';
  if (!resolvedPhone) {
    const privSnap = await getDoc(doc(db, 'globalUsers', currentUser.id, 'private', 'info')).catch(
      () => null
    );
    if (privSnap?.exists()) {
      resolvedPhone = String((privSnap.data() as { phone?: string }).phone || '');
    }
  }
  const creds = await computeCredentialHashes(cleanPass, currentUser.id, resolvedPhone);

  let existingPhoneProofVerifier = '';
  if (!resolvedPhone) {
    const dirSnap = await getDoc(doc(db, 'loginDirectory', loginKey)).catch(() => null);
    if (dirSnap?.exists()) {
      existingPhoneProofVerifier = String(
        (dirSnap.data() as { phoneProofVerifier?: string }).phoneProofVerifier || ''
      );
    }
  }

  let existingSessionCreatedAt = nowIso;
  let existingMemberCreatedAt = nowIso;
  if (fbUser.isAnonymous) {
    const [sessionSnap, memberSnap] = await Promise.all([
      getDoc(doc(db, 'activeSessions', fbUser.uid)).catch(() => null),
      currentUser.workspaceId
        ? getDoc(doc(db, 'workspaces', currentUser.workspaceId, 'members', fbUser.uid)).catch(
            () => null
          )
        : Promise.resolve(null),
    ]);
    if (sessionSnap?.exists()) {
      existingSessionCreatedAt = String(
        (sessionSnap.data() as { createdAt?: string }).createdAt || nowIso
      );
    }
    if (memberSnap?.exists()) {
      existingMemberCreatedAt = String(
        (memberSnap.data() as { createdAt?: string }).createdAt || nowIso
      );
    }
  }

  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'loginDirectory', loginKey), {
      salt: creds.salt,
      passwordHash: creds.passwordHash,
      claimVerifier: creds.claimVerifier,
      phoneProofVerifier: creds.phoneProofVerifier || existingPhoneProofVerifier,
      mustChangePassword: false,
      updatedAt: nowIso,
    });
    batch.update(doc(db, 'globalUsers', currentUser.id), {
      mustChangePassword: false,
      updatedAt: nowIso,
    });
    batch.update(doc(db, 'globalUsers', currentUser.id, 'private', 'info'), {
      salt: creds.salt,
      passwordHash: creds.passwordHash,
      mustChangePassword: false,
    });
    if (fbUser.isAnonymous) {
      batch.set(doc(db, 'activeSessions', fbUser.uid), {
        uid: fbUser.uid,
        userId: currentUser.id,
        loginKey,
        role: currentUser.role,
        workspaceId: currentUser.workspaceId || '',
        fullName: currentUser.fullName,
        linkedProfileId: currentUser.linkedProfileId || currentUser.id,
        claimProof: creds.claimProof,
        createdAt: existingSessionCreatedAt,
        updatedAt: nowIso,
      });
    }
    if (currentUser.workspaceId && currentUser.linkedProfileId) {
      batch.update(
        doc(db, 'workspaces', currentUser.workspaceId, 'accounts', `acc_${currentUser.linkedProfileId}`),
        {
          mustChangePassword: false,
          updatedAt: nowIso,
        }
      );
    }
    if (currentUser.workspaceId && fbUser.isAnonymous) {
      batch.set(doc(db, 'workspaces', currentUser.workspaceId, 'members', fbUser.uid), {
        uid: fbUser.uid,
        workspaceId: currentUser.workspaceId,
        role: currentUser.role,
        linkedProfileId: currentUser.linkedProfileId || currentUser.id,
        userId: currentUser.id,
        loginKey,
        claimProof: creds.claimProof,
        createdAt: existingMemberCreatedAt,
      });
    }
    await batch.commit();
    if (currentUser.workspaceId && fbUser.isAnonymous) {
      await getDoc(doc(db, 'workspaces', currentUser.workspaceId, 'members', fbUser.uid)).catch(
        () => null
      );
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `loginDirectory/${loginKey}`);
  }

  return {
    ...currentUser,
    mustChangePassword: false,
    updatedAt: nowIso,
  };
}

export async function logoutFromFirestore(currentUser: SessionUser | null): Promise<void> {
  const fbUser = auth.currentUser;
  if (fbUser && fbUser.isAnonymous) {
    await deleteDoc(doc(db, 'activeSessions', fbUser.uid)).catch(() => {});
    if (currentUser?.workspaceId) {
      await deleteDoc(doc(db, 'workspaces', currentUser.workspaceId, 'members', fbUser.uid)).catch(() => {});
    }
  }
  await signOutFirebase();
}

// ============================================================================
// OWNER DASHBOARD SUBSCRIPTIONS & MUTATIONS
// ============================================================================

export function subscribeOwnerWorkspaces(
  onData: (workspaces: Workspace[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  return onSnapshot(
    collection(db, 'workspaces'),
    (snap) => {
      const list = snap.docs
        .map((d) => d.data() as Workspace)
        .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
      onData(list);
    },
    (err) => {
      if (onError) onError(err);
      logFirestoreError(err, OperationType.LIST, 'workspaces');
    }
  );
}

export function subscribeOwnerApplicants(
  onData: (applicants: SessionUser[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const q = query(collection(db, 'globalUsers'), where('role', '==', 'applicant'));
  return onSnapshot(
    q,
    (snap) => {
      void (async () => {
        try {
          const items = await Promise.all(
            snap.docs.map(async (d) => {
              const gData = d.data() as Record<string, unknown>;
              let privData: Record<string, unknown> | undefined;
              try {
                const pSnap = await getDoc(doc(db, 'globalUsers', d.id, 'private', 'info'));
                if (pSnap.exists()) privData = pSnap.data() as Record<string, unknown>;
              } catch {
                // ignore missing private doc
              }
              return buildSessionUserFromParts(gData, privData);
            })
          );
          items.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
          onData(items);
        } catch (err) {
          if (onError) onError(err);
          logFirestoreError(err, OperationType.GET, 'globalUsers/applicants');
        }
      })();
    },
    (err) => {
      if (onError) onError(err);
      logFirestoreError(err, OperationType.LIST, 'globalUsers');
    }
  );
}

export interface OwnerLeaderAccountItem {
  account: WorkspaceAccount;
  workspace: Workspace;
}

export function subscribeOwnerLeaderAccounts(
  workspaces: Workspace[],
  onData: (items: OwnerLeaderAccountItem[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  if (workspaces.length === 0) {
    onData([]);
    return () => {};
  }

  const perWsAccounts = new Map<string, WorkspaceAccount[]>();
  const perWsServants = new Map<string, Map<string, Servant>>();
  const wsById = new Map(workspaces.map((w) => [w.id, w]));

  const emitAll = () => {
    const merged: OwnerLeaderAccountItem[] = [];
    for (const [wsId, ws] of wsById.entries()) {
      const list = perWsAccounts.get(wsId) || [];
      const srvMap = perWsServants.get(wsId);
      const seenProfileIds = new Set<string>();

      for (const rawAccount of list) {
        const srv = srvMap?.get(rawAccount.linkedProfileId);
        let account = rawAccount;
        if (srv) {
          seenProfileIds.add(srv.id);
          // Profile doc (servants) is the SSOT for identity fields; password resets only bump accounts.updatedAt
          account = {
            ...rawAccount,
            fullName: srv.fullName?.trim() || rawAccount.fullName,
            phone: srv.phone !== undefined ? srv.phone : rawAccount.phone,
            username: srv.username?.trim() || rawAccount.username,
            role: srv.role || rawAccount.role,
          };
        }
        if (account.role === 'head_servant' || account.role === 'assistant_head') {
          merged.push({ account, workspace: ws });
        }
      }

      // Surface any head_servant / assistant_head present in servants even if accounts doc drifted or is absent
      if (srvMap) {
        for (const srv of srvMap.values()) {
          if (
            !seenProfileIds.has(srv.id) &&
            (srv.role === 'head_servant' || srv.role === 'assistant_head')
          ) {
            merged.push({
              account: {
                id: `acc_${srv.id}`,
                workspaceId: wsId,
                username: srv.username || '',
                role: srv.role,
                fullName: srv.fullName || '',
                phone: srv.phone || '',
                linkedProfileId: srv.id,
                mustChangePassword: false,
                isActive: true,
                createdAt: srv.createdAt || '',
                updatedAt: srv.updatedAt || '',
              },
              workspace: ws,
            });
          }
        }
      }
    }
    merged.sort((a, b) => {
      const roleOrder = (r: UserRole) => (r === 'head_servant' ? 0 : 1);
      const diff = roleOrder(a.account.role) - roleOrder(b.account.role);
      if (diff !== 0) return diff;
      return (a.workspace.className || '').localeCompare(b.workspace.className || '', 'ar');
    });
    onData(merged);
  };

  const unsubs: Unsubscribe[] = [];
  for (const ws of workspaces) {
    unsubs.push(
      onSnapshot(
        collection(db, 'workspaces', ws.id, 'accounts'),
        (snap) => {
          perWsAccounts.set(
            ws.id,
            snap.docs.map((d) => d.data() as WorkspaceAccount)
          );
          emitAll();
        },
        (err) => {
          if (onError) onError(err);
          logFirestoreError(err, OperationType.LIST, `workspaces/${ws.id}/accounts`);
        }
      )
    );
    unsubs.push(
      onSnapshot(
        collection(db, 'workspaces', ws.id, 'servants'),
        (snap) => {
          const map = new Map<string, Servant>();
          for (const d of snap.docs) {
            const s = d.data() as Servant;
            map.set(s.id, s);
          }
          perWsServants.set(ws.id, map);
          emitAll();
        },
        () => {
          // auxiliary profile reconciliation listener
        }
      )
    );
  }

  return () => {
    for (const u of unsubs) u();
  };
}

export function subscribeWorkspaceAccounts(
  workspaceId: string,
  onData: (accounts: WorkspaceAccount[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  if (!workspaceId) {
    onData([]);
    return () => {};
  }

  let rawAccounts: WorkspaceAccount[] = [];
  const srvMap = new Map<string, Servant>();
  const stuMap = new Map<string, Student>();

  const emitMerged = () => {
    const list = rawAccounts
      .map((acc) => {
        if (acc.role === 'student') {
          const stu = stuMap.get(acc.linkedProfileId);
          if (stu) {
            return {
              ...acc,
              fullName: stu.fullName?.trim() || acc.fullName,
              phone: stu.phone || stu.parentPhone || acc.phone,
              username: stu.username?.trim() || acc.username,
            };
          }
        } else {
          const srv = srvMap.get(acc.linkedProfileId);
          if (srv) {
            return {
              ...acc,
              fullName: srv.fullName?.trim() || acc.fullName,
              phone: srv.phone !== undefined ? srv.phone : acc.phone,
              username: srv.username?.trim() || acc.username,
              role: srv.role || acc.role,
            };
          }
        }
        return acc;
      })
      .sort((a, b) => (a.fullName || '').localeCompare(b.fullName || '', 'ar'));
    onData(list);
  };

  const u1 = onSnapshot(
    collection(db, 'workspaces', workspaceId, 'accounts'),
    (snap) => {
      rawAccounts = snap.docs.map((d) => d.data() as WorkspaceAccount);
      emitMerged();
    },
    (err) => {
      if (onError) onError(err);
      logFirestoreError(err, OperationType.LIST, `workspaces/${workspaceId}/accounts`);
    }
  );

  const u2 = onSnapshot(
    collection(db, 'workspaces', workspaceId, 'servants'),
    (snap) => {
      srvMap.clear();
      snap.docs.forEach((d) => {
        const s = d.data() as Servant;
        srvMap.set(s.id, s);
      });
      emitMerged();
    },
    () => {
      // auxiliary servant reconciliation listener
    }
  );

  const u3 = onSnapshot(
    collection(db, 'workspaces', workspaceId, 'students'),
    (snap) => {
      stuMap.clear();
      snap.docs.forEach((d) => {
        const s = d.data() as Student;
        stuMap.set(s.id, s);
      });
      emitMerged();
    },
    () => {
      // auxiliary student reconciliation listener
    }
  );

  return () => {
    u1();
    u2();
    u3();
  };
}

export async function createWorkspaceInFirestore(payload: {
  applicantId?: string;
  churchName: string;
  className: string;
  stages: WorkspaceStage[];
  logoUrl: string;
  verse: string;
  headFullName: string;
  headUsername: string;
  headPhone: string;
  headTempPassword: string;
}): Promise<Workspace> {
  const cleanChurch = payload.churchName.trim();
  const cleanClass = payload.className.trim();
  const cleanHeadName = payload.headFullName.trim();
  const cleanHeadUser = payload.headUsername.trim();
  const cleanHeadPhone = payload.headPhone.trim();
  const cleanHeadPass = String(payload.headTempPassword || '');

  if (!cleanChurch || !cleanClass || !cleanHeadName || !cleanHeadUser || cleanHeadPass.length < 6) {
    throw new Error('يرجى استيفاء بيانات الكنيسة والفصل وأمين الفصل وكلمة المرور المؤقتة (6 أحرف فأكثر).');
  }

  const validStages = payload.stages
    .map((s, idx) => ({ id: (s.id || '').trim() || `stg_${idx + 1}`, name: s.name.trim() }))
    .filter((s) => s.name.length > 0);
  if (validStages.length === 0) {
    throw new Error('يرجى إضافة مرحلة دراسية واحدة على الأقل.');
  }

  const grades = validStages.map((s) => s.name);
  const stageConfig = grades.join('، ');
  const cleanVerse = payload.verse.trim() || DEFAULT_WORKSPACE_VERSE;

  const loginKey = toLoginKey(cleanHeadUser);
  try {
    const dirSnap = await getDoc(doc(db, 'loginDirectory', loginKey));
    if (dirSnap.exists()) {
      const existingDir = dirSnap.data() as LoginDirectoryEntry;
      if (!payload.applicantId || existingDir.userId !== payload.applicantId) {
        throw new Error('اسم المستخدم الخاص بأمين الفصل مستخدم بالفعل.');
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('مستخدم بالفعل')) throw err;
    handleFirestoreError(err, OperationType.GET, `loginDirectory/${loginKey}`);
  }

  const nowIso = new Date().toISOString();
  const workspaceId = sanitizeId('ws');
  const headServantId = sanitizeId('srv');
  const headUserId = payload.applicantId ? payload.applicantId : `usr_${headServantId}`;
  const ownerUid = auth.currentUser?.uid || 'owner_root';

  let oldApplicantLoginKey: string | null = null;
  if (payload.applicantId) {
    try {
      const appSnap = await getDoc(doc(db, 'globalUsers', payload.applicantId));
      if (appSnap.exists()) {
        const oldUsername = String(appSnap.data().username || '');
        if (oldUsername && oldUsername !== cleanHeadUser) {
          oldApplicantLoginKey = toLoginKey(oldUsername);
        }
      }
    } catch {
      // ignore
    }
  }

  const creds = await computeCredentialHashes(cleanHeadPass, headUserId, cleanHeadPhone);

  const newWorkspace: Workspace = {
    id: workspaceId,
    churchName: cleanChurch,
    className: cleanClass,
    stageConfig,
    grades,
    stages: validStages,
    logoUrl: payload.logoUrl || '',
    verse: cleanVerse,
    status: 'active',
    headServantId,
    headServantName: cleanHeadName,
    ownerUid,
    studentCount: 0,
    servantCount: 1,
    customGroupIds: [],
    actionPresets: [],
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const headServant: Servant = {
    id: headServantId,
    workspaceId,
    fullName: cleanHeadName,
    role: 'head_servant',
    phone: cleanHeadPhone,
    assignedGrade: grades[0],
    gender: 'ذكر',
    avatarUrl: '',
    username: cleanHeadUser,
    bio: `أمين خدمة ${cleanClass}`,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const headAccount: WorkspaceAccount = {
    id: `acc_${headServantId}`,
    workspaceId,
    username: cleanHeadUser,
    role: 'head_servant',
    fullName: cleanHeadName,
    phone: cleanHeadPhone,
    linkedProfileId: headServantId,
    mustChangePassword: true,
    isActive: true,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const wsChatId = `ws_chat_${workspaceId}`;
  const wsChatMsgId = sanitizeId('msg');
  const directChatId = `direct_${headUserId}`;
  const directMsgId = sanitizeId('msg');

  const ops: BatchOp[] = [
    { type: 'set', ref: doc(db, 'workspaces', workspaceId), data: { ...newWorkspace } },
    ...(payload.applicantId
      ? [
          {
            type: 'set' as const,
            ref: doc(db, 'workspaces', workspaceId, 'members', payload.applicantId),
            data: {
              uid: payload.applicantId,
              workspaceId,
              role: 'head_servant',
              linkedProfileId: headServantId,
              userId: headUserId,
              loginKey,
              createdAt: nowIso,
            },
          },
        ]
      : []),
    {
      type: 'set',
      ref: doc(db, 'workspaces', workspaceId, 'servants', headServantId),
      data: { ...headServant },
    },
    {
      type: 'set',
      ref: doc(db, 'workspaces', workspaceId, 'accounts', headAccount.id),
      data: { ...headAccount },
    },
    {
      type: 'set',
      ref: doc(db, 'globalUsers', headUserId),
      data: stripUndefined({
        id: headUserId,
        username: cleanHeadUser,
        role: 'head_servant',
        workspaceId,
        fullName: cleanHeadName,
        status: 'active',
        mustChangePassword: true,
        linkedProfileId: headServantId,
        ownerUid: payload.applicantId || undefined,
        approvedWorkspaceId: workspaceId,
        createdAt: nowIso,
        updatedAt: nowIso,
      }),
    },
    {
      type: 'set',
      ref: doc(db, 'globalUsers', headUserId, 'private', 'info'),
      data: {
        userId: headUserId,
        phone: cleanHeadPhone,
        passwordHash: creds.passwordHash,
        salt: creds.salt,
        mustChangePassword: true,
        linkedProfileId: headServantId,
      },
    },
    {
      type: 'set',
      ref: doc(db, 'loginDirectory', loginKey),
      data: {
        loginKey,
        userId: headUserId,
        username: cleanHeadUser,
        role: 'head_servant',
        workspaceId,
        fullName: cleanHeadName,
        status: 'active',
        mustChangePassword: true,
        linkedProfileId: headServantId,
        salt: creds.salt,
        passwordHash: creds.passwordHash,
        claimVerifier: creds.claimVerifier,
        phoneProofVerifier: creds.phoneProofVerifier,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    },
    {
      type: 'set',
      ref: doc(db, 'environmentChat', wsChatId),
      data: {
        id: wsChatId,
        type: 'workspace_internal',
        title: `شات خدام: ${cleanClass}`,
        workspaceId,
        churchName: cleanChurch,
        className: cleanClass,
        lastMessage: `تم افتتاح قناة التواصل الداخلية لفريق خدمة ${cleanClass}.`,
        lastMessageAt: nowIso,
      },
    },
    {
      type: 'set',
      ref: doc(db, 'environmentChat', wsChatId, 'messages', wsChatMsgId),
      data: {
        id: wsChatMsgId,
        channelId: wsChatId,
        senderUid: ownerUid,
        senderId: 'owner_root',
        senderName: 'إدارة المنصة',
        senderRole: 'environment_owner',
        senderWorkspaceName: cleanClass,
        text: `أهلاً بكم خدام ${cleanClass} (${cleanChurch}). هذه القناة مخصصة للتنسيق الداخلي بين أمين الفصل والخدام.`,
        createdAt: nowIso,
        isSystem: true,
      },
    },
    {
      type: 'set',
      ref: doc(db, 'environmentChat', directChatId),
      data: {
        id: directChatId,
        type: 'direct',
        title: `${cleanHeadName} — ${cleanChurch}`,
        participantUid: payload.applicantId || headUserId,
        participantUserId: headUserId,
        participantName: cleanHeadName,
        participantRole: 'head_servant',
        workspaceId,
        churchName: cleanChurch,
        className: cleanClass,
        lastMessage: `تم تدشين مساحة «${cleanClass}» وتعيين كلمة المرور المؤقتة.`,
        lastMessageAt: nowIso,
      },
    },
    {
      type: 'set',
      ref: doc(db, 'environmentChat', directChatId, 'messages', directMsgId),
      data: {
        id: directMsgId,
        channelId: directChatId,
        senderUid: ownerUid,
        senderId: 'owner_root',
        senderName: 'صاحب الـ Environment',
        senderRole: 'environment_owner',
        senderWorkspaceName: 'الإدارة المركزية للمنصة',
        text: `تم إطلاق مساحة خدمة «${cleanClass}» بنجاح. اسم المستخدم: ${cleanHeadUser}`,
        createdAt: nowIso,
        isSystem: true,
      },
    },
  ];

  if (oldApplicantLoginKey) {
    ops.push({ type: 'delete', ref: doc(db, 'loginDirectory', oldApplicantLoginKey) });
  }

  try {
    await commitBatchOps(ops);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `workspaces/${workspaceId}`);
  }

  return newWorkspace;
}

export async function toggleWorkspaceStatusInFirestore(
  workspaceId: string,
  nextStatus: WorkspaceStatus
): Promise<void> {
  try {
    await updateDoc(doc(db, 'workspaces', workspaceId), {
      status: nextStatus,
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `workspaces/${workspaceId}`);
  }
}

export async function updateApplicantStatusInFirestore(
  applicantId: string,
  status: AccountStatus
): Promise<void> {
  const nowIso = new Date().toISOString();
  try {
    const gSnap = await getDoc(doc(db, 'globalUsers', applicantId));
    if (!gSnap.exists()) return;
    const username = String(gSnap.data().username || '');
    const ops: BatchOp[] = [
      {
        type: 'update',
        ref: doc(db, 'globalUsers', applicantId),
        data: { status, updatedAt: nowIso },
      },
    ];
    if (username) {
      ops.push({
        type: 'update',
        ref: doc(db, 'loginDirectory', toLoginKey(username)),
        data: { status, updatedAt: nowIso },
      });
    }
    await commitBatchOps(ops);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `globalUsers/${applicantId}`);
  }
}

export async function deleteWorkspaceCascadeInFirestore(workspaceId: string): Promise<void> {
  const subcollections = [
    'students',
    'servants',
    'accounts',
    'monthlySchedules',
    'visitationSchedules',
    'announcements',
    'changeRequests',
    'servantLogs',
    'members',
  ];

  const ops: BatchOp[] = [];
  try {
    for (const sub of subcollections) {
      const snap = await getDocs(collection(db, 'workspaces', workspaceId, sub));
      snap.docs.forEach((d) => ops.push({ type: 'delete', ref: d.ref }));
    }

    const usersSnap = await getDocs(
      query(collection(db, 'globalUsers'), where('workspaceId', '==', workspaceId))
    );
    const leaderIds = new Set<string>();
    const allDeletedUserIds = new Set<string>();
    for (const uDoc of usersSnap.docs) {
      const uData = uDoc.data();
      allDeletedUserIds.add(uDoc.id);
      const username = String(uData.username || '');
      if (username) {
        ops.push({ type: 'delete', ref: doc(db, 'loginDirectory', toLoginKey(username)) });
      }
      ops.push({ type: 'delete', ref: doc(db, 'globalUsers', uDoc.id, 'private', 'info') });
      ops.push({ type: 'delete', ref: uDoc.ref });
      if (uData.role === 'head_servant' || uData.role === 'assistant_head') {
        leaderIds.add(uDoc.id);
        const directId = `direct_${uDoc.id}`;
        const directMsgs = await getDocs(collection(db, 'environmentChat', directId, 'messages'));
        directMsgs.docs.forEach((m) => ops.push({ type: 'delete', ref: m.ref }));
        ops.push({ type: 'delete', ref: doc(db, 'environmentChat', directId) });
      }
    }

    // Remove deleted leaders from custom chat groups
    if (leaderIds.size > 0) {
      const customGroupsSnap = await getDocs(
        query(collection(db, 'environmentChat'), where('isCustomGroup', '==', true))
      ).catch(() => null);
      if (customGroupsSnap) {
        for (const gDoc of customGroupsSnap.docs) {
          const gData = gDoc.data() as EnvironmentChatChannel;
          const memberIds = Array.isArray(gData.memberIds) ? gData.memberIds : [];
          const toRemove = memberIds.filter((id) => leaderIds.has(id));
          if (toRemove.length > 0) {
            const nextMembers = memberIds.filter((id) => !leaderIds.has(id));
            ops.push({
              type: 'update',
              ref: gDoc.ref,
              data: {
                memberIds: nextMembers,
              },
            });
          }
        }
      }
    }

    // Clean up activeSessions for deleted workspace users
    if (allDeletedUserIds.size > 0) {
      const sessionsSnap = await getDocs(
        query(collection(db, 'activeSessions'), where('workspaceId', '==', workspaceId))
      ).catch(() => null);
      if (sessionsSnap) {
        for (const sDoc of sessionsSnap.docs) {
          ops.push({ type: 'delete', ref: sDoc.ref });
        }
      }
    }

    const wsChatId = `ws_chat_${workspaceId}`;
    const wsMsgs = await getDocs(collection(db, 'environmentChat', wsChatId, 'messages'));
    wsMsgs.docs.forEach((m) => ops.push({ type: 'delete', ref: m.ref }));
    ops.push({ type: 'delete', ref: doc(db, 'environmentChat', wsChatId) });
    ops.push({ type: 'delete', ref: doc(db, 'workspaces', workspaceId) });

    await commitBatchOps(ops);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `workspaces/${workspaceId}`);
  }
}

// ============================================================================
// WORKSPACE REAL-TIME SUBSCRIPTION (BUNDLE)
// ============================================================================

async function ensureWorkspaceMembershipReady(
  workspaceId: string,
  currentUser: SessionUser
): Promise<boolean> {
  const fbUser = auth.currentUser;
  if (!fbUser) return false;
  if (currentUser.role === 'environment_owner' && !fbUser.isAnonymous) {
    return true;
  }

  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const sessionSnap = await getDoc(doc(db, 'activeSessions', fbUser.uid));
      if (sessionSnap.exists()) {
        if (currentUser.role === 'environment_owner') {
          return true;
        }
        const sessionData = sessionSnap.data() as ActiveSession;
        const memberRef = doc(db, 'workspaces', workspaceId, 'members', fbUser.uid);
        const memberSnap = await getDoc(memberRef);
        const targetLinkedId =
          sessionData.linkedProfileId || currentUser.linkedProfileId || currentUser.id;
        if (memberSnap.exists()) {
          return true;
        }
        if (sessionData.workspaceId === workspaceId && sessionData.claimProof) {
          await setDoc(memberRef, {
            uid: fbUser.uid,
            workspaceId,
            role: sessionData.role || currentUser.role,
            linkedProfileId: targetLinkedId,
            userId: sessionData.userId || currentUser.id,
            loginKey: sessionData.loginKey || toLoginKey(currentUser.username),
            claimProof: sessionData.claimProof,
            createdAt: new Date().toISOString(),
          });
          return true;
        }
      }
    } catch {
      // retry briefly if session/member write is still propagating
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }

  return false;
}

export function subscribeWorkspaceBundle(
  workspaceId: string,
  currentUser: SessionUser,
  onBundle: (bundle: WorkspaceBundle) => void,
  onError: (message: string) => void
): Unsubscribe {
  const isStudent = currentUser.role === 'student';
  const isAdmin =
    currentUser.role === 'environment_owner' ||
    currentUser.role === 'head_servant' ||
    currentUser.role === 'assistant_head';

  let disposed = false;
  let currentWorkspace: Workspace | null = null;
  let students: Student[] = [];
  let servants: Servant[] = [];
  let accounts: WorkspaceAccount[] = [];
  let monthlySchedules: MonthlySchedule[] = [];
  let visitationSchedules: VisitationRecord[] = [];
  let announcements: Announcement[] = [];
  let changeRequests: ChangeRequest[] = [];
  let servantLogs: ServantLog[] = [];

  const emitIfReady = () => {
    if (disposed || !currentWorkspace) return;
    onBundle({
      workspace: currentWorkspace,
      students,
      servants,
      accounts,
      monthlySchedules,
      visitationSchedules,
      announcements,
      changeRequests,
      servantLogs,
    });
  };

  const unsubs: Unsubscribe[] = [];

  const attachListeners = () => {
    if (disposed) return;

    unsubs.push(
      onSnapshot(
        doc(db, 'workspaces', workspaceId),
        (snap) => {
          if (!snap.exists()) {
            onError('مساحة الخدمة غير موجودة أو تم حذفها.');
            return;
          }
          currentWorkspace = snap.data() as Workspace;
          emitIfReady();
        },
        (err) => {
          onError('تعذر مزامنة بيانات الفصل.');
          logFirestoreError(err, OperationType.GET, `workspaces/${workspaceId}`);
        }
      )
    );

    unsubs.push(
      onSnapshot(
        collection(db, 'workspaces', workspaceId, 'servants'),
        (snap) => {
          servants = snap.docs.map((d) => d.data() as Servant);
          emitIfReady();
        },
        (err) => logFirestoreError(err, OperationType.LIST, `workspaces/${workspaceId}/servants`)
      )
    );

    unsubs.push(
      onSnapshot(
        collection(db, 'workspaces', workspaceId, 'monthlySchedules'),
        (snap) => {
          monthlySchedules = snap.docs
            .map((d) => d.data() as MonthlySchedule)
            .sort((a, b) => (a.date || '').localeCompare(b.date || ''));
          emitIfReady();
        },
        (err) =>
          logFirestoreError(
            err,
            OperationType.LIST,
            `workspaces/${workspaceId}/monthlySchedules`
          )
      )
    );

    const annQuery = isStudent
      ? query(
          collection(db, 'workspaces', workspaceId, 'announcements'),
          where('target', 'in', ['all', 'students_only'])
        )
      : collection(db, 'workspaces', workspaceId, 'announcements');

    unsubs.push(
      onSnapshot(
        annQuery,
        (snap) => {
          announcements = snap.docs
            .map((d) => d.data() as Announcement)
            .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
          emitIfReady();
        },
        (err) =>
          logFirestoreError(err, OperationType.LIST, `workspaces/${workspaceId}/announcements`)
      )
    );

    if (isStudent && currentUser.linkedProfileId) {
      unsubs.push(
        onSnapshot(
          doc(db, 'workspaces', workspaceId, 'students', currentUser.linkedProfileId),
          (snap) => {
            students = snap.exists() ? [snap.data() as Student] : [];
            emitIfReady();
          },
          (err) =>
            logFirestoreError(
              err,
              OperationType.GET,
              `workspaces/${workspaceId}/students/${currentUser.linkedProfileId}`
            )
        )
      );
      unsubs.push(
        onSnapshot(
          query(
            collection(db, 'workspaces', workspaceId, 'changeRequests'),
            where('studentId', '==', currentUser.linkedProfileId)
          ),
          (snap) => {
            changeRequests = snap.docs
              .map((d) => d.data() as ChangeRequest)
              .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
            emitIfReady();
          },
          (err) =>
            logFirestoreError(err, OperationType.LIST, `workspaces/${workspaceId}/changeRequests`)
        )
      );
    } else {
      unsubs.push(
        onSnapshot(
          collection(db, 'workspaces', workspaceId, 'students'),
          (snap) => {
            students = snap.docs
              .map((d) => d.data() as Student)
              .sort((a, b) => a.fullName.localeCompare(b.fullName, 'ar'));
            emitIfReady();
          },
          (err) => {
            onError('تعذر تحميل قائمة المخدومين بسبب الصلاحيات.');
            logFirestoreError(err, OperationType.LIST, `workspaces/${workspaceId}/students`);
          }
        )
      );
      unsubs.push(
        onSnapshot(
          collection(db, 'workspaces', workspaceId, 'visitationSchedules'),
          (snap) => {
            visitationSchedules = snap.docs.map((d) => d.data() as VisitationRecord);
            emitIfReady();
          },
          (err) =>
            logFirestoreError(
              err,
              OperationType.LIST,
              `workspaces/${workspaceId}/visitationSchedules`
            )
        )
      );
      unsubs.push(
        onSnapshot(
          collection(db, 'workspaces', workspaceId, 'changeRequests'),
          (snap) => {
            changeRequests = snap.docs
              .map((d) => d.data() as ChangeRequest)
              .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
            emitIfReady();
          },
          (err) =>
            logFirestoreError(err, OperationType.LIST, `workspaces/${workspaceId}/changeRequests`)
        )
      );
    }

    if (isAdmin) {
      unsubs.push(
        onSnapshot(
          collection(db, 'workspaces', workspaceId, 'accounts'),
          (snap) => {
            accounts = snap.docs.map((d) => d.data() as WorkspaceAccount);
            emitIfReady();
          },
          (err) => {
            onError('تعذر تحميل حسابات الفصل بسبب الصلاحيات.');
            logFirestoreError(err, OperationType.LIST, `workspaces/${workspaceId}/accounts`);
          }
        )
      );
      unsubs.push(
        onSnapshot(
          collection(db, 'workspaces', workspaceId, 'servantLogs'),
          (snap) => {
            servantLogs = snap.docs
              .map((d) => d.data() as ServantLog)
              .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
            emitIfReady();
          },
          (err) =>
            logFirestoreError(err, OperationType.LIST, `workspaces/${workspaceId}/servantLogs`)
        )
      );
    }
  };

  void (async () => {
    const ready = await ensureWorkspaceMembershipReady(workspaceId, currentUser);
    if (disposed) return;
    if (!ready) {
      onError('تعذر التحقق من ربط الجلسة بمساحة الخدمة. يرجى المحاولة مرة أخرى.');
      return;
    }
    attachListeners();
  })();

  return () => {
    disposed = true;
    for (const u of unsubs) u();
  };
}

// ============================================================================
// STUDENTS, ATTENDANCE, POINTS & ANNOUNCEMENTS
// ============================================================================

export async function recordBulkAttendanceInFirestore(
  workspaceId: string,
  date: string,
  sessionType: 'mass' | 'sunday_school',
  records: Array<{ studentId: string; status: 'present' | 'absent' }>,
  recordedBy: string,
  currentStudents: Student[]
): Promise<void> {
  const nowIso = new Date().toISOString();
  const byId = new Map(currentStudents.map((s) => [s.id, s]));
  const ops: BatchOp[] = [];

  for (const rec of records) {
    const stu = byId.get(rec.studentId);
    if (!stu) continue;
    const filtered = stu.attendanceHistory.filter(
      (a) => !(a.date === date && a.sessionType === sessionType)
    );
    const nextHistory: AttendanceRecord[] = [
      ...filtered,
      { date, sessionType, status: rec.status, recordedBy },
    ].slice(-200);
    const presentCount = nextHistory.filter((a) => a.status === 'present').length;
    const attendanceRate =
      nextHistory.length > 0 ? Math.round((presentCount / nextHistory.length) * 100) : 100;
    ops.push({
      type: 'update',
      ref: doc(db, 'workspaces', workspaceId, 'students', stu.id),
      data: {
        attendanceHistory: nextHistory,
        evaluations: { ...stu.evaluations, attendanceRate },
        updatedAt: nowIso,
      },
    });
  }

  try {
    await commitBatchOps(ops);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `workspaces/${workspaceId}/students`);
  }
}

export async function recordBulkPointsInFirestore(
  workspaceId: string,
  studentIds: string[],
  amount: number,
  mode: 'bonus' | 'penalty',
  reason: string,
  recordedBy: string,
  currentStudents: Student[]
): Promise<void> {
  const delta = mode === 'penalty' ? -Math.abs(amount) : Math.abs(amount);
  const nowIso = new Date().toISOString();
  const dateStr = getLocalIsoDate();
  const byId = new Map(currentStudents.map((s) => [s.id, s]));
  const ops: BatchOp[] = [];

  for (const id of studentIds) {
    const stu = byId.get(id);
    if (!stu) continue;
    const nextPoints = Math.max(0, (stu.points || 0) + delta);
    const nextHistory = [
      {
        id: sanitizeId('pt'),
        amount: delta,
        reason,
        date: dateStr,
        recordedBy,
      },
      ...(stu.pointsHistory || []),
    ].slice(0, 200);
    const existingBadges = Array.isArray(stu.badges) ? stu.badges : [];
    const nextBadges =
      nextPoints >= 300 && !existingBadges.includes('درع التفوق الذهبي')
        ? [...existingBadges, 'درع التفوق الذهبي']
        : existingBadges;
    ops.push({
      type: 'update',
      ref: doc(db, 'workspaces', workspaceId, 'students', stu.id),
      data: {
        points: nextPoints,
        pointsHistory: nextHistory,
        badges: nextBadges,
        updatedAt: nowIso,
      },
    });
  }

  try {
    await commitBatchOps(ops);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `workspaces/${workspaceId}/students`);
  }
}

export async function createAnnouncementInFirestore(
  workspaceId: string,
  data: { title: string; body: string; target: AnnouncementTarget; isUrgent: boolean },
  currentUser: SessionUser
): Promise<void> {
  const id = sanitizeId('ann');
  const nowIso = new Date().toISOString();
  const roleLabel =
    currentUser.role === 'head_servant'
      ? 'أمين الفصل'
      : currentUser.role === 'assistant_head'
      ? 'الأمين المساعد'
      : currentUser.role === 'environment_owner'
      ? 'إدارة المنصة'
      : 'خادم';

  const announcement: Announcement = {
    id,
    workspaceId,
    title: data.title.trim(),
    body: data.body.trim(),
    target: data.target,
    isUrgent: Boolean(data.isUrgent),
    authorName: currentUser.fullName,
    authorRole: roleLabel,
    createdAt: nowIso,
  };

  try {
    await setDoc(doc(db, 'workspaces', workspaceId, 'announcements', id), announcement);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `workspaces/${workspaceId}/announcements/${id}`);
  }
}

export async function deleteAnnouncementInFirestore(
  workspaceId: string,
  announcementId: string
): Promise<void> {
  try {
    await deleteDoc(doc(db, 'workspaces', workspaceId, 'announcements', announcementId));
  } catch (err) {
    handleFirestoreError(
      err,
      OperationType.DELETE,
      `workspaces/${workspaceId}/announcements/${announcementId}`
    );
  }
}

export async function addStudentInFirestore(
  workspaceId: string,
  form: {
    fullName: string;
    grade: string;
    gender: Gender;
    birthDate: string;
    phone: string;
    parentPhone: string;
    address: string;
    username: string;
    tempPassword: string;
  },
  workspace: Workspace
): Promise<string> {
  const cleanName = form.fullName.trim();
  const cleanUser = form.username.trim();
  const cleanPass = String(form.tempPassword || '').trim() || generateSecureTempPassword(8);
  if (!cleanName || !cleanUser || cleanPass.length < 6) {
    throw new Error('يرجى إدخال اسم المخدوم واسم المستخدم وكلمة مرور (6 أحرف فأكثر).');
  }

  const loginKey = toLoginKey(cleanUser);
  try {
    const dirSnap = await getDoc(doc(db, 'loginDirectory', loginKey));
    if (dirSnap.exists()) {
      throw new Error('اسم المستخدم مسجل مسبقاً.');
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('مسجل مسبقاً')) throw err;
    handleFirestoreError(err, OperationType.GET, `loginDirectory/${loginKey}`);
  }

  const nowIso = new Date().toISOString();
  const stuId = sanitizeId('stu');
  const userId = `usr_${stuId}`;
  const phoneForReset = form.parentPhone.trim() || form.phone.trim();
  const creds = await computeCredentialHashes(cleanPass, userId, phoneForReset);

  const student: Student = {
    id: stuId,
    workspaceId,
    fullName: cleanName,
    grade: form.grade || workspace.grades?.[0] || 'المرحلة الأولى',
    gender: form.gender || 'ذكر',
    birthDate: form.birthDate.trim(),
    phone: form.phone.trim(),
    parentPhone: form.parentPhone.trim(),
    address: form.address.trim(),
    avatarUrl: '',
    points: 0,
    badges: [],
    evaluations: { memoryVerse: 80, bibleQuiz: 80, behavior: 90, attendanceRate: 100 },
    attendanceHistory: [],
    pointsHistory: [],
    username: cleanUser,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const account: WorkspaceAccount = {
    id: `acc_${stuId}`,
    workspaceId,
    username: cleanUser,
    role: 'student',
    fullName: cleanName,
    phone: phoneForReset,
    linkedProfileId: stuId,
    mustChangePassword: true,
    isActive: true,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const ops: BatchOp[] = [
    { type: 'set', ref: doc(db, 'workspaces', workspaceId, 'students', stuId), data: { ...student } },
    { type: 'set', ref: doc(db, 'workspaces', workspaceId, 'accounts', account.id), data: { ...account } },
    {
      type: 'set',
      ref: doc(db, 'globalUsers', userId),
      data: {
        id: userId,
        username: cleanUser,
        role: 'student',
        workspaceId,
        fullName: cleanName,
        status: 'active',
        mustChangePassword: true,
        linkedProfileId: stuId,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    },
    {
      type: 'set',
      ref: doc(db, 'globalUsers', userId, 'private', 'info'),
      data: {
        userId,
        phone: phoneForReset,
        passwordHash: creds.passwordHash,
        salt: creds.salt,
        mustChangePassword: true,
        linkedProfileId: stuId,
      },
    },
    {
      type: 'set',
      ref: doc(db, 'loginDirectory', loginKey),
      data: {
        loginKey,
        userId,
        username: cleanUser,
        role: 'student',
        workspaceId,
        fullName: cleanName,
        status: 'active',
        mustChangePassword: true,
        linkedProfileId: stuId,
        salt: creds.salt,
        passwordHash: creds.passwordHash,
        claimVerifier: creds.claimVerifier,
        phoneProofVerifier: creds.phoneProofVerifier,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    },
    {
      type: 'update',
      ref: doc(db, 'workspaces', workspaceId),
      data: { studentCount: increment(1), updatedAt: nowIso },
    },
  ];

  try {
    await commitBatchOps(ops);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `workspaces/${workspaceId}/students/${stuId}`);
  }
  return account.id;
}

export async function importStudentsInFirestore(
  workspaceId: string,
  previewItems: import('../utils/api').ImportPreviewItem[],
  workspace: Workspace,
  existingStudents: Student[]
): Promise<{ importedCount: number; updatedCount: number; skippedCount: number }> {
  const existingById = new Map(existingStudents.map((s) => [s.id, s]));
  const existingUsers = new Set(existingStudents.map((s) => (s.username || '').trim()).filter(Boolean));
  const defaultGrade = workspace.grades?.[0] || 'المرحلة الأولى';
  const nowIso = new Date().toISOString();

  let importedCount = 0;
  let updatedCount = 0;
  let skippedCount = 0;
  const ops: BatchOp[] = [];

  // Prefetch docs for update items in parallel chunks (concurrency 12)
  const updateItemsWithPhone = previewItems.filter(
    (it) =>
      it.status === 'update' &&
      it.existingStudentId &&
      it.updatePatch &&
      (it.updatePatch.parentPhone || it.updatePatch.phone || '').trim().length > 0
  );
  const accExistsMap = new Map<string, boolean>();
  const privExistsMap = new Map<string, boolean>();
  const dirSnapMap = new Map<string, LoginDirectoryEntry | null>();

  for (let c = 0; c < updateItemsWithPhone.length; c += 12) {
    const chunk = updateItemsWithPhone.slice(c, c + 12);
    await Promise.all(
      chunk.map(async (it) => {
        const target = existingById.get(it.existingStudentId!);
        if (!target) return;
        const userId = `usr_${target.id}`;
        const [accSnap, privSnap, dirSnap] = await Promise.all([
          getDoc(doc(db, 'workspaces', workspaceId, 'accounts', `acc_${target.id}`)).catch(() => null),
          getDoc(doc(db, 'globalUsers', userId, 'private', 'info')).catch(() => null),
          target.username
            ? getDoc(doc(db, 'loginDirectory', toLoginKey(target.username))).catch(() => null)
            : Promise.resolve(null),
        ]);
        accExistsMap.set(target.id, Boolean(accSnap?.exists()));
        privExistsMap.set(target.id, Boolean(privSnap?.exists()));
        if (target.username) {
          dirSnapMap.set(
            target.username,
            dirSnap?.exists() ? (dirSnap.data() as LoginDirectoryEntry) : null
          );
        }
      })
    );
  }

  for (let i = 0; i < previewItems.length; i++) {
    const item = previewItems[i];
    if (item.status === 'skip') {
      skippedCount++;
      continue;
    }

    if (item.status === 'update' && item.existingStudentId && item.updatePatch) {
      const target = existingById.get(item.existingStudentId);
      if (!target) {
        skippedCount++;
        continue;
      }
      const studentPatch: Record<string, unknown> = { updatedAt: nowIso };
      if (item.updatePatch.parentPhone !== undefined) {
        studentPatch.parentPhone = item.updatePatch.parentPhone;
      }
      if (item.updatePatch.phone !== undefined) {
        studentPatch.phone = item.updatePatch.phone;
      }
      if (item.updatePatch.address !== undefined) {
        studentPatch.address = item.updatePatch.address;
      }
      if (item.updatePatch.birthDate !== undefined) {
        studentPatch.birthDate = item.updatePatch.birthDate;
      }
      if (item.updatePatch.grade !== undefined) {
        studentPatch.grade = item.updatePatch.grade;
      }

      ops.push({
        type: 'update',
        ref: doc(db, 'workspaces', workspaceId, 'students', target.id),
        data: studentPatch,
      });

      // Keep linked accounts, private contact info, and phoneProofVerifier synchronized when phone changed
      const newContactPhone = (
        item.updatePatch.parentPhone ||
        item.updatePatch.phone ||
        ''
      ).trim();
      if (newContactPhone) {
        if (accExistsMap.get(target.id)) {
          ops.push({
            type: 'update',
            ref: doc(db, 'workspaces', workspaceId, 'accounts', `acc_${target.id}`),
            data: { phone: newContactPhone, updatedAt: nowIso },
          });
        }

        const userId = `usr_${target.id}`;
        if (privExistsMap.get(target.id)) {
          ops.push({
            type: 'update',
            ref: doc(db, 'globalUsers', userId, 'private', 'info'),
            data: { phone: newContactPhone },
          });
        }

        if (target.username) {
          const dirData = dirSnapMap.get(target.username);
          if (dirData) {
            const normPhone = normalizePhone(newContactPhone);
            const nextPhoneVerifier = normPhone
              ? await sha256Hex(await derivePhoneProof(dirData.salt, normPhone))
              : '';
            ops.push({
              type: 'update',
              ref: doc(db, 'loginDirectory', toLoginKey(target.username)),
              data: {
                phoneProofVerifier: nextPhoneVerifier,
                updatedAt: nowIso,
              },
            });
          }
        }
      }

      updatedCount++;
      continue;
    }

    // status === 'new'
    const cleanName = item.fullName.trim().slice(0, 160);
    if (cleanName.length < 2) {
      skippedCount++;
      continue;
    }

    let cleanUser = (item.username || '').trim();
    if (!cleanUser) {
      cleanUser = `stu_${Date.now().toString(36)}_${i + 1}_${randomSalt(2)}`;
    }
    if (existingUsers.has(cleanUser)) {
      if (!item.username) {
        cleanUser = `stu_${Date.now().toString(36)}_${randomSalt(3)}`;
      } else {
        skippedCount++;
        continue;
      }
    }

    let loginKey = toLoginKey(cleanUser);
    try {
      const dirSnap = await getDoc(doc(db, 'loginDirectory', loginKey));
      if (dirSnap.exists()) {
        if (!item.username) {
          cleanUser = `stu_${Date.now().toString(36)}_${randomSalt(4)}`;
          loginKey = toLoginKey(cleanUser);
          const retrySnap = await getDoc(doc(db, 'loginDirectory', loginKey));
          if (retrySnap.exists()) {
            skippedCount++;
            continue;
          }
        } else {
          skippedCount++;
          continue;
        }
      }
    } catch {
      skippedCount++;
      continue;
    }

    existingUsers.add(cleanUser);

    const stuId = sanitizeId('stu');
    const userId = `usr_${stuId}`;
    const phoneForReset = (item.parentPhone || item.phone || '').trim();
    const rawPass = (item.tempPassword || '').trim();
    const pass = rawPass.length >= 6 ? rawPass : generateSecureTempPassword(8);
    const creds = await computeCredentialHashes(pass, userId, phoneForReset);

    const student: Student = {
      id: stuId,
      workspaceId,
      fullName: cleanName,
      grade: (item.grade || '').trim() || defaultGrade,
      gender: item.gender === 'أنثى' ? 'أنثى' : 'ذكر',
      birthDate: (item.birthDate || '').trim().slice(0, 20),
      phone: (item.phone || '').trim().slice(0, 40),
      parentPhone: (item.parentPhone || '01000000000').trim().slice(0, 40),
      address: (item.address || 'غير مسجل').trim().slice(0, 240),
      avatarUrl: '',
      points: 0,
      badges: [],
      evaluations: { memoryVerse: 80, bibleQuiz: 80, behavior: 90, attendanceRate: 100 },
      attendanceHistory: [],
      pointsHistory: [],
      username: cleanUser,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const account: WorkspaceAccount = {
      id: `acc_${stuId}`,
      workspaceId,
      username: cleanUser,
      role: 'student',
      fullName: cleanName,
      phone: phoneForReset.slice(0, 40),
      linkedProfileId: stuId,
      mustChangePassword: true,
      isActive: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    ops.push({ type: 'set', ref: doc(db, 'workspaces', workspaceId, 'students', stuId), data: { ...student } });
    ops.push({ type: 'set', ref: doc(db, 'workspaces', workspaceId, 'accounts', account.id), data: { ...account } });
    ops.push({
      type: 'set',
      ref: doc(db, 'globalUsers', userId),
      data: {
        id: userId,
        username: cleanUser,
        role: 'student',
        workspaceId,
        fullName: cleanName,
        status: 'active',
        mustChangePassword: true,
        linkedProfileId: stuId,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    });
    ops.push({
      type: 'set',
      ref: doc(db, 'globalUsers', userId, 'private', 'info'),
      data: {
        userId,
        phone: phoneForReset.slice(0, 40),
        passwordHash: creds.passwordHash,
        salt: creds.salt,
        mustChangePassword: true,
        linkedProfileId: stuId,
      },
    });
    ops.push({
      type: 'set',
      ref: doc(db, 'loginDirectory', loginKey),
      data: {
        loginKey,
        userId,
        username: cleanUser,
        role: 'student',
        workspaceId,
        fullName: cleanName,
        status: 'active',
        mustChangePassword: true,
        linkedProfileId: stuId,
        salt: creds.salt,
        passwordHash: creds.passwordHash,
        claimVerifier: creds.claimVerifier,
        phoneProofVerifier: creds.phoneProofVerifier,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    });
    importedCount++;
  }

  if (ops.length > 0) {
    if (importedCount > 0) {
      ops.push({
        type: 'update',
        ref: doc(db, 'workspaces', workspaceId),
        data: { studentCount: increment(importedCount), updatedAt: nowIso },
      });
    }
    try {
      await commitBatchOps(ops);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `workspaces/${workspaceId}/students`);
    }
  }

  return { importedCount, updatedCount, skippedCount };
}

export async function updateStudentInFirestore(
  workspaceId: string,
  student: Student,
  originalUsername?: string
): Promise<void> {
  const cleanName = student.fullName.trim();
  if (!cleanName) {
    throw new Error('يرجى إدخال اسم المخدوم.');
  }
  const cleanOldUser = (originalUsername ?? student.username ?? '').trim();
  const cleanNewUser = (student.username ?? '').trim();

  await syncUnifiedAccountAcrossFirestore({
    workspaceId,
    linkedProfileId: student.id,
    oldUsername: cleanOldUser,
    currentRole: 'student',
    fullName: cleanName,
    phone: student.phone.trim() || student.parentPhone.trim(),
    username: cleanNewUser || undefined,
    assignedGrade: student.grade,
    gender: student.gender,
    avatarUrl: student.avatarUrl,
    includeRoleAndStatus: false,
    studentFields: {
      birthDate: student.birthDate,
      phone: student.phone,
      parentPhone: student.parentPhone,
      address: student.address,
      points: student.points,
      badges: student.badges,
      evaluations: student.evaluations,
      attendanceHistory: student.attendanceHistory,
      pointsHistory: student.pointsHistory,
    },
  });
}

export async function deleteStudentInFirestore(
  workspaceId: string,
  student: Student,
  currentTotalStudents: number,
  visitations: VisitationRecord[]
): Promise<void> {
  const nowIso = new Date().toISOString();
  const userId = `usr_${student.id}`;
  const ops: BatchOp[] = [
    { type: 'delete', ref: doc(db, 'workspaces', workspaceId, 'students', student.id) },
    { type: 'delete', ref: doc(db, 'workspaces', workspaceId, 'accounts', `acc_${student.id}`) },
    { type: 'delete', ref: doc(db, 'globalUsers', userId, 'private', 'info') },
    { type: 'delete', ref: doc(db, 'globalUsers', userId) },
    {
      type: 'update',
      ref: doc(db, 'workspaces', workspaceId),
      data: { studentCount: increment(-1), updatedAt: nowIso },
    },
  ];
  if (student.username) {
    ops.push({ type: 'delete', ref: doc(db, 'loginDirectory', toLoginKey(student.username)) });
  }
  for (const vis of visitations) {
    if (vis.studentId === student.id) {
      ops.push({ type: 'delete', ref: doc(db, 'workspaces', workspaceId, 'visitationSchedules', vis.id) });
    }
  }

  try {
    await commitBatchOps(ops);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `workspaces/${workspaceId}/students/${student.id}`);
  }
}

export async function runBatchStudentsActionInFirestore(
  workspaceId: string,
  action: 'promote_grade' | 'delete_grade' | 'reset_points',
  fromGrade: string,
  toGrade: string,
  confirmKeyword: string,
  students: Student[],
  visitations: VisitationRecord[]
): Promise<void> {
  const nowIso = new Date().toISOString();
  const ops: BatchOp[] = [];

  if (action === 'promote_grade') {
    if (!fromGrade || !toGrade) throw new Error('يرجى تحديد المرحلة الحالية والمرحلة المستهدفة.');
    for (const s of students) {
      if (s.grade === fromGrade) {
        ops.push({
          type: 'update',
          ref: doc(db, 'workspaces', workspaceId, 'students', s.id),
          data: { grade: toGrade, updatedAt: nowIso },
        });
      }
    }
  } else if (action === 'delete_grade') {
    if (!fromGrade) throw new Error('يرجى تحديد المرحلة المراد حذفها.');
    if (confirmKeyword !== 'تأكيد' && confirmKeyword !== 'تأكيد الحذف') {
      throw new Error('يرجى كتابة كلمة «تأكيد» للمتابعة.');
    }
    const toDelete = students.filter((s) => s.grade === fromGrade);
    for (const s of toDelete) {
      const userId = `usr_${s.id}`;
      ops.push({ type: 'delete', ref: doc(db, 'workspaces', workspaceId, 'students', s.id) });
      ops.push({ type: 'delete', ref: doc(db, 'workspaces', workspaceId, 'accounts', `acc_${s.id}`) });
      ops.push({ type: 'delete', ref: doc(db, 'globalUsers', userId, 'private', 'info') });
      ops.push({ type: 'delete', ref: doc(db, 'globalUsers', userId) });
      if (s.username) {
        ops.push({ type: 'delete', ref: doc(db, 'loginDirectory', toLoginKey(s.username)) });
      }
      for (const vis of visitations) {
        if (vis.studentId === s.id) {
          ops.push({ type: 'delete', ref: doc(db, 'workspaces', workspaceId, 'visitationSchedules', vis.id) });
        }
      }
    }
    if (toDelete.length > 0) {
      ops.push({
        type: 'update',
        ref: doc(db, 'workspaces', workspaceId),
        data: { studentCount: increment(-toDelete.length), updatedAt: nowIso },
      });
    }
  } else if (action === 'reset_points') {
    if (confirmKeyword !== 'تأكيد' && confirmKeyword !== 'تصفير النقاط') {
      throw new Error('يرجى كتابة كلمة «تأكيد» للمتابعة.');
    }
    for (const s of students) {
      ops.push({
        type: 'update',
        ref: doc(db, 'workspaces', workspaceId, 'students', s.id),
        data: { points: 0, pointsHistory: [], updatedAt: nowIso },
      });
    }
  }

  if (ops.length === 0) return;
  try {
    await commitBatchOps(ops);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `workspaces/${workspaceId}/students`);
  }
}

// ============================================================================
// WEEKLY SCHEDULES & VISITATION BOARD
// ============================================================================

export async function saveMonthlyScheduleInFirestore(
  workspaceId: string,
  payload: Omit<MonthlySchedule, 'id' | 'workspaceId' | 'createdAt' | 'updatedAt'> & { id?: string },
  existingSchedules: MonthlySchedule[],
  scheduleSegmentsToPersist?: ScheduleSegmentConfig[]
): Promise<void> {
  const nowIso = new Date().toISOString();
  const existing = payload.id ? existingSchedules.find((s) => s.id === payload.id) : undefined;
  const id = existing?.id || sanitizeId('sch');

  const sanitizedSegments = payload.segmentConfigs
    ? payload.segmentConfigs.slice(0, 40).map((seg) => ({
        key: String(seg.key || sanitizeId('seg')),
        label: String(seg.label || '').trim(),
        isCustom: Boolean(seg.isCustom),
        defaultEnabled: Boolean(seg.defaultEnabled),
      }))
    : undefined;

  const docData: MonthlySchedule = stripUndefined({
    id,
    workspaceId,
    date: payload.date,
    dateLabel: payload.dateLabel || formatLiveArabicDate(payload.date),
    grade: payload.grade,
    lessonTitle: payload.lessonTitle,
    memoryVerse: payload.memoryVerse || '',
    primaryTeacherId: payload.primaryTeacherId || '',
    primaryTeacherName: payload.primaryTeacherName || '',
    backupTeacherId: payload.backupTeacherId || '',
    backupTeacherName: payload.backupTeacherName || '-- بدون خادم احتياطي --',
    stageLessons: payload.stageLessons,
    segments: payload.segments,
    segmentDetails: payload.segmentDetails,
    segmentConfigs: sanitizedSegments,
    notes: payload.notes || '',
    createdAt: existing?.createdAt || nowIso,
    updatedAt: nowIso,
  });

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'workspaces', workspaceId, 'monthlySchedules', id), docData);
    if (scheduleSegmentsToPersist) {
      const sanitizedWsSegments = scheduleSegmentsToPersist.slice(0, 40).map((seg) => ({
        key: String(seg.key || sanitizeId('seg')),
        label: String(seg.label || '').trim(),
        isCustom: Boolean(seg.isCustom),
        defaultEnabled: Boolean(seg.defaultEnabled),
      }));
      batch.update(doc(db, 'workspaces', workspaceId), {
        scheduleSegments: sanitizedWsSegments,
        updatedAt: nowIso,
      });
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(
      err,
      OperationType.WRITE,
      `workspaces/${workspaceId}/monthlySchedules/${id}`
    );
  }
}

export async function updateWorkspaceScheduleSegmentsInFirestore(
  workspaceId: string,
  scheduleSegments: ScheduleSegmentConfig[]
): Promise<void> {
  const sanitized = scheduleSegments.slice(0, 40).map((seg) => ({
    key: String(seg.key || sanitizeId('seg')),
    label: String(seg.label || '').trim(),
    isCustom: Boolean(seg.isCustom),
    defaultEnabled: Boolean(seg.defaultEnabled),
  }));

  try {
    await updateDoc(doc(db, 'workspaces', workspaceId), {
      scheduleSegments: sanitized,
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `workspaces/${workspaceId}`);
  }
}

export async function pruneExpiredSchedulesInFirestore(
  workspaceId: string,
  existingSchedules: MonthlySchedule[]
): Promise<number> {
  const cutoff = getLocalIsoDate(new Date(Date.now() - 14 * 24 * 60 * 60 * 1000));
  const expired = existingSchedules.filter((s) => s.date && s.date < cutoff);
  if (expired.length === 0) return 0;

  const ops: BatchOp[] = expired.map((s) => ({
    type: 'delete',
    ref: doc(db, 'workspaces', workspaceId, 'monthlySchedules', s.id),
  }));

  try {
    await commitBatchOps(ops);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `workspaces/${workspaceId}/monthlySchedules`);
  }
  return expired.length;
}

export async function swapMonthlyScheduleTeachersInFirestore(
  workspaceId: string,
  sch: MonthlySchedule,
  stageIndex = 0
): Promise<void> {
  const nowIso = new Date().toISOString();
  let nextStageLessons = sch.stageLessons ? [...sch.stageLessons] : undefined;
  let nextPrimaryId = sch.primaryTeacherId;
  let nextPrimaryName = sch.primaryTeacherName;
  let nextBackupId = sch.backupTeacherId;
  let nextBackupName = sch.backupTeacherName;

  if (nextStageLessons && nextStageLessons[stageIndex]) {
    const sl = { ...nextStageLessons[stageIndex] };
    const pId = sl.primaryTeacherId;
    const pName =
      sl.primaryTeacherId === '__custom__'
        ? sl.customPrimaryTeacherName || sl.primaryTeacherName
        : sl.primaryTeacherName;
    const bId = sl.backupTeacherId;
    const bName = sl.backupTeacherName === '-- بدون خادم احتياطي --' ? '' : sl.backupTeacherName;

    sl.primaryTeacherId = bId;
    sl.primaryTeacherName = bName;
    sl.customPrimaryTeacherName = '';
    sl.backupTeacherId = pId;
    sl.backupTeacherName = pName || '-- بدون خادم احتياطي --';
    nextStageLessons[stageIndex] = sl;

    if (stageIndex === 0) {
      nextPrimaryId = sl.primaryTeacherId;
      nextPrimaryName = sl.primaryTeacherName;
      nextBackupId = sl.backupTeacherId;
      nextBackupName = sl.backupTeacherName;
    }
  } else {
    const isCustomPrimary = sch.primaryTeacherId === '__custom__';
    nextPrimaryId = sch.backupTeacherId;
    nextPrimaryName = sch.backupTeacherName === '-- بدون خادم احتياطي --' ? '' : sch.backupTeacherName;
    nextBackupId = isCustomPrimary ? '' : sch.primaryTeacherId;
    nextBackupName = isCustomPrimary
      ? '-- بدون خادم احتياطي --'
      : sch.primaryTeacherName || '-- بدون خادم احتياطي --';
  }

  try {
    await updateDoc(
      doc(db, 'workspaces', workspaceId, 'monthlySchedules', sch.id),
      stripUndefined({
        primaryTeacherId: nextPrimaryId,
        primaryTeacherName: nextPrimaryName,
        backupTeacherId: nextBackupId,
        backupTeacherName: nextBackupName,
        stageLessons: nextStageLessons,
        updatedAt: nowIso,
      })
    );
  } catch (err) {
    handleFirestoreError(
      err,
      OperationType.UPDATE,
      `workspaces/${workspaceId}/monthlySchedules/${sch.id}`
    );
  }
}

export async function deleteMonthlyScheduleInFirestore(
  workspaceId: string,
  scheduleId: string
): Promise<void> {
  try {
    await deleteDoc(doc(db, 'workspaces', workspaceId, 'monthlySchedules', scheduleId));
  } catch (err) {
    handleFirestoreError(
      err,
      OperationType.DELETE,
      `workspaces/${workspaceId}/monthlySchedules/${scheduleId}`
    );
  }
}

export async function autoDistributeVisitationInFirestore(
  workspaceId: string,
  weekLabel: string,
  students: Student[],
  servants: Servant[],
  existingVisitations: VisitationRecord[]
): Promise<void> {
  if (servants.length === 0) throw new Error('لا يوجد خدام لتوزيع الافتقاد عليهم.');
  if (students.length === 0) throw new Error('لا يوجد مخدومون لتوزيعهم حالياً.');

  const nowIso = new Date().toISOString();
  const prevByStudentId = new Map<string, VisitationRecord>();
  for (const v of existingVisitations) {
    if (v.studentId) prevByStudentId.set(v.studentId, v);
  }
  const ops: BatchOp[] = existingVisitations.map((v) => ({
    type: 'delete',
    ref: doc(db, 'workspaces', workspaceId, 'visitationSchedules', v.id),
  }));

  students.forEach((stu, idx) => {
    const srv = servants[idx % servants.length];
    const id = sanitizeId('vis');
    const prev = prevByStudentId.get(stu.id);
    const rec: VisitationRecord = {
      id,
      workspaceId,
      studentId: stu.id,
      studentName: stu.fullName,
      studentGrade: stu.grade,
      studentPhone: stu.phone,
      parentPhone: stu.parentPhone,
      servantId: srv.id,
      servantName: srv.fullName,
      status: prev?.status || 'pending',
      weekLabel,
      notes: prev?.notes || '',
      lastUpdatedAt: nowIso,
    };
    ops.push({ type: 'set', ref: doc(db, 'workspaces', workspaceId, 'visitationSchedules', id), data: { ...rec } });
  });

  try {
    await commitBatchOps(ops);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `workspaces/${workspaceId}/visitationSchedules`);
  }
}

export async function resetVisitationStatusesInFirestore(
  workspaceId: string,
  weekLabel: string,
  existingVisitations: VisitationRecord[]
): Promise<void> {
  if (existingVisitations.length === 0) return;
  const nowIso = new Date().toISOString();
  const ops: BatchOp[] = existingVisitations.map((v) => ({
    type: 'update',
    ref: doc(db, 'workspaces', workspaceId, 'visitationSchedules', v.id),
    data: { status: 'pending', weekLabel, lastUpdatedAt: nowIso },
  }));

  try {
    await commitBatchOps(ops);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `workspaces/${workspaceId}/visitationSchedules`);
  }
}

export async function updateVisitationInFirestore(
  workspaceId: string,
  visitId: string,
  status: VisitationStatus,
  notes?: string
): Promise<void> {
  const nowIso = new Date().toISOString();
  const patch: Record<string, unknown> = { status, lastUpdatedAt: nowIso };
  if (notes !== undefined) patch.notes = notes;
  try {
    await updateDoc(doc(db, 'workspaces', workspaceId, 'visitationSchedules', visitId), patch);
  } catch (err) {
    handleFirestoreError(
      err,
      OperationType.UPDATE,
      `workspaces/${workspaceId}/visitationSchedules/${visitId}`
    );
  }
}

export async function bulkAssignVisitationInFirestore(
  workspaceId: string,
  servant: Servant,
  studentIds: string[],
  weekLabel: string,
  students: Student[],
  existingVisitations: VisitationRecord[]
): Promise<void> {
  const nowIso = new Date().toISOString();
  const selectedSet = new Set(studentIds);
  const ops: BatchOp[] = [];

  for (const vis of existingVisitations) {
    if (vis.servantId === servant.id && !selectedSet.has(vis.studentId)) {
      ops.push({
        type: 'delete',
        ref: doc(db, 'workspaces', workspaceId, 'visitationSchedules', vis.id),
      });
    } else if (vis.servantId !== servant.id && selectedSet.has(vis.studentId)) {
      ops.push({
        type: 'update',
        ref: doc(db, 'workspaces', workspaceId, 'visitationSchedules', vis.id),
        data: {
          servantId: servant.id,
          servantName: servant.fullName,
          weekLabel,
          lastUpdatedAt: nowIso,
        },
      });
    }
  }

  const existingByStudentId = new Set(existingVisitations.map((v) => v.studentId));
  const studentById = new Map(students.map((s) => [s.id, s]));

  for (const stuId of studentIds) {
    if (existingByStudentId.has(stuId)) continue;
    const stu = studentById.get(stuId);
    if (!stu) continue;
    const id = sanitizeId('vis');
    const rec: VisitationRecord = {
      id,
      workspaceId,
      studentId: stu.id,
      studentName: stu.fullName,
      studentGrade: stu.grade,
      studentPhone: stu.phone,
      parentPhone: stu.parentPhone,
      servantId: servant.id,
      servantName: servant.fullName,
      status: 'pending',
      weekLabel,
      notes: '',
      lastUpdatedAt: nowIso,
    };
    ops.push({ type: 'set', ref: doc(db, 'workspaces', workspaceId, 'visitationSchedules', id), data: { ...rec } });
  }

  if (ops.length === 0) return;
  try {
    await commitBatchOps(ops);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `workspaces/${workspaceId}/visitationSchedules`);
  }
}

// ============================================================================
// LEADERSHIP, SERVANTS, CHANGE REQUESTS, SECURITY & BRANDING
// ============================================================================

export async function addServantInFirestore(
  workspaceId: string,
  form: {
    fullName: string;
    role: 'head_servant' | 'assistant_head' | 'servant';
    phone: string;
    assignedGrade: string;
    username: string;
    tempPassword: string;
    bio: string;
  },
  workspace: Workspace
): Promise<string> {
  const cleanName = form.fullName.trim();
  const cleanUser = form.username.trim();
  const cleanPhone = form.phone.trim();
  const cleanPass = String(form.tempPassword || '').trim() || generateSecureTempPassword(8);
  if (!cleanName || !cleanUser || cleanPass.length < 6) {
    throw new Error('يرجى إدخال اسم الخادم واسم المستخدم وكلمة المرور المؤقتة (6 أحرف فأكثر).');
  }

  const loginKey = toLoginKey(cleanUser);
  try {
    const dirSnap = await getDoc(doc(db, 'loginDirectory', loginKey));
    if (dirSnap.exists()) {
      throw new Error('اسم المستخدم مستخدم بالفعل.');
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('مستخدم بالفعل')) throw err;
    handleFirestoreError(err, OperationType.GET, `loginDirectory/${loginKey}`);
  }

  const nowIso = new Date().toISOString();
  const srvId = sanitizeId('srv');
  const userId = `usr_${srvId}`;
  const creds = await computeCredentialHashes(cleanPass, userId, cleanPhone);

  const servant: Servant = {
    id: srvId,
    workspaceId,
    fullName: cleanName,
    role: form.role,
    phone: cleanPhone,
    assignedGrade: form.assignedGrade.trim() || workspace.grades?.[0] || '',
    gender: 'ذكر',
    avatarUrl: '',
    username: cleanUser,
    bio: form.bio.trim(),
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const account: WorkspaceAccount = {
    id: `acc_${srvId}`,
    workspaceId,
    username: cleanUser,
    role: form.role,
    fullName: cleanName,
    phone: cleanPhone,
    linkedProfileId: srvId,
    mustChangePassword: true,
    isActive: true,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const ops: BatchOp[] = [
    { type: 'set', ref: doc(db, 'workspaces', workspaceId, 'servants', srvId), data: { ...servant } },
    { type: 'set', ref: doc(db, 'workspaces', workspaceId, 'accounts', account.id), data: { ...account } },
    {
      type: 'set',
      ref: doc(db, 'globalUsers', userId),
      data: {
        id: userId,
        username: cleanUser,
        role: form.role,
        workspaceId,
        fullName: cleanName,
        status: 'active',
        mustChangePassword: true,
        linkedProfileId: srvId,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    },
    {
      type: 'set',
      ref: doc(db, 'globalUsers', userId, 'private', 'info'),
      data: {
        userId,
        phone: cleanPhone,
        passwordHash: creds.passwordHash,
        salt: creds.salt,
        mustChangePassword: true,
        linkedProfileId: srvId,
      },
    },
    {
      type: 'set',
      ref: doc(db, 'loginDirectory', loginKey),
      data: {
        loginKey,
        userId,
        username: cleanUser,
        role: form.role,
        workspaceId,
        fullName: cleanName,
        status: 'active',
        mustChangePassword: true,
        linkedProfileId: srvId,
        salt: creds.salt,
        passwordHash: creds.passwordHash,
        claimVerifier: creds.claimVerifier,
        phoneProofVerifier: creds.phoneProofVerifier,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    },
    {
      type: 'update',
      ref: doc(db, 'workspaces', workspaceId),
      data: {
        servantCount: increment(1),
        ...(form.role === 'head_servant'
          ? { headServantId: srvId, headServantName: cleanName }
          : {}),
        updatedAt: nowIso,
      },
    },
  ];

  try {
    await commitBatchOps(ops);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `workspaces/${workspaceId}/servants/${srvId}`);
  }
  return account.id;
}

export interface UnifiedAccountSyncPayload {
  workspaceId: string;
  linkedProfileId: string;
  oldUsername: string;
  currentRole: UserRole;
  fullName?: string;
  phone?: string;
  username?: string;
  role?: 'head_servant' | 'assistant_head' | 'servant' | 'student';
  assignedGrade?: string;
  gender?: Gender;
  avatarUrl?: string;
  bio?: string;
  isActive?: boolean;
  restrictSelfFields?: boolean;
  includeRoleAndStatus?: boolean;
  studentFields?: {
    birthDate?: string;
    phone?: string;
    parentPhone?: string;
    address?: string;
    points?: number;
    badges?: string[];
    evaluations?: Student['evaluations'];
    attendanceHistory?: Student['attendanceHistory'];
    pointsHistory?: Student['pointsHistory'];
  };
  auditLog?: {
    actorName: string;
    action: string;
    details: string;
  };
}

export async function syncUnifiedAccountAcrossFirestore(
  payload: UnifiedAccountSyncPayload
): Promise<void> {
  const { workspaceId, linkedProfileId, currentRole } = payload;
  const cleanOldUser = (payload.oldUsername || '').trim();
  const cleanNewUser =
    payload.username !== undefined ? payload.username.trim() : cleanOldUser;
  const usernameChanged = Boolean(cleanOldUser && cleanNewUser && cleanNewUser !== cleanOldUser);

  if (payload.username !== undefined && (cleanNewUser.length < 2 || cleanNewUser.length > 64)) {
    throw new Error('اسم المستخدم يجب أن يكون بين حرفين و64 حرفاً.');
  }
  if (payload.fullName !== undefined && !payload.fullName.trim()) {
    throw new Error('يرجى إدخال الاسم الكامل.');
  }

  const oldLoginKey = cleanOldUser ? toLoginKey(cleanOldUser) : '';
  const newLoginKey = cleanNewUser ? toLoginKey(cleanNewUser) : '';

  let oldDirData: LoginDirectoryEntry | null = null;
  let accData: WorkspaceAccount | null = null;
  let wsData: Workspace | null = null;
  let oldProfileData: Record<string, unknown> | null = null;

  const willBeStudentPreview = (payload.role ?? currentRole) === 'student';
  const wasStudent = currentRole === 'student';
  const roleTierChanged = payload.role !== undefined && wasStudent !== willBeStudentPreview;

  try {
    const [oldDirSnap, newDirSnap, accSnap, wsSnap, oldProfileSnap] = await Promise.all([
      oldLoginKey ? getDoc(doc(db, 'loginDirectory', oldLoginKey)) : Promise.resolve(null),
      usernameChanged && newLoginKey
        ? getDoc(doc(db, 'loginDirectory', newLoginKey))
        : Promise.resolve(null),
      getDoc(doc(db, 'workspaces', workspaceId, 'accounts', `acc_${linkedProfileId}`)),
      getDoc(doc(db, 'workspaces', workspaceId)),
      roleTierChanged
        ? getDoc(
            doc(
              db,
              'workspaces',
              workspaceId,
              wasStudent ? 'students' : 'servants',
              linkedProfileId
            )
          )
        : Promise.resolve(null),
    ]);

    if (newDirSnap && newDirSnap.exists()) {
      throw new Error('اسم المستخدم الجديد مستخدم بالفعل لحساب آخر.');
    }

    oldDirData = oldDirSnap?.exists() ? (oldDirSnap.data() as LoginDirectoryEntry) : null;
    accData = accSnap?.exists() ? (accSnap.data() as WorkspaceAccount) : null;
    wsData = wsSnap?.exists() ? (wsSnap.data() as Workspace) : null;
    oldProfileData = oldProfileSnap?.exists()
      ? (oldProfileSnap.data() as Record<string, unknown>)
      : null;
  } catch (err) {
    if (err instanceof Error && err.message.includes('مستخدم بالفعل')) {
      throw err;
    }
    handleFirestoreError(err, OperationType.GET, `workspaces/${workspaceId}/accounts/acc_${linkedProfileId}`);
  }

  if (!oldDirData && !accData) {
    throw new Error('تعذر العثور على بيانات الحساب المرتبط في قاعدة البيانات.');
  }

  const nowIso = new Date().toISOString();
  let userId = String(oldDirData?.userId || `usr_${linkedProfileId}`);
  if (!oldDirData) {
    const candidateGlobal = await getDoc(doc(db, 'globalUsers', userId)).catch(() => null);
    if (!candidateGlobal?.exists()) {
      const linkedSnap = await getDocs(
        query(collection(db, 'globalUsers'), where('linkedProfileId', '==', linkedProfileId))
      ).catch(() => null);
      if (linkedSnap && !linkedSnap.empty) {
        userId = linkedSnap.docs[0].id;
      }
    }
  }
  const nextRole = (payload.role ?? accData?.role ?? currentRole) as
    | 'head_servant'
    | 'assistant_head'
    | 'servant'
    | 'student';
  const nextFullName = (
    payload.fullName !== undefined
      ? payload.fullName
      : accData?.fullName || oldDirData?.fullName || ''
  ).trim();
  const nextPhone = (
    payload.phone !== undefined ? payload.phone : accData?.phone || ''
  ).trim();
  const nextIsActive =
    payload.isActive !== undefined ? payload.isActive : (accData?.isActive ?? true);
  const nextStatus: AccountStatus = nextIsActive ? 'active' : 'suspended';
  const willBeStudent = nextRole === 'student';
  const defaultGrade = payload.assignedGrade?.trim() || wsData?.grades?.[0] || 'المرحلة الأولى';
  const effectiveUsername = cleanNewUser || accData?.username || oldDirData?.username || '';
  const includeRoleAndStatus =
    payload.includeRoleAndStatus ?? (!wasStudent || !willBeStudent);

  const ops: BatchOp[] = [];

  // 1. Profile document (servants / students) + role-tier migration if needed
  if (wasStudent === willBeStudent) {
    if (!willBeStudent) {
      const servantPatch = payload.restrictSelfFields
        ? stripUndefined({
            fullName: nextFullName,
            phone: nextPhone,
            avatarUrl: payload.avatarUrl,
            bio: payload.bio !== undefined ? payload.bio.trim() : undefined,
            updatedAt: nowIso,
          })
        : stripUndefined({
            fullName: nextFullName,
            phone: nextPhone,
            username: effectiveUsername || undefined,
            role: nextRole,
            assignedGrade:
              payload.assignedGrade !== undefined ? payload.assignedGrade.trim() : undefined,
            gender: payload.gender,
            avatarUrl: payload.avatarUrl,
            bio: payload.bio !== undefined ? payload.bio.trim() : undefined,
            updatedAt: nowIso,
          });
      ops.push({
        type: 'update',
        ref: doc(db, 'workspaces', workspaceId, 'servants', linkedProfileId),
        data: servantPatch,
      });
    } else {
      const stuPhone =
        payload.studentFields?.phone !== undefined ? payload.studentFields.phone : nextPhone;
      const studentPatch = stripUndefined({
        fullName: nextFullName,
        grade: payload.assignedGrade !== undefined ? payload.assignedGrade.trim() : undefined,
        gender: payload.gender,
        birthDate: payload.studentFields?.birthDate,
        phone: stuPhone,
        parentPhone: payload.studentFields?.parentPhone,
        address: payload.studentFields?.address,
        avatarUrl: payload.avatarUrl,
        points: payload.studentFields?.points,
        badges: payload.studentFields?.badges,
        evaluations: payload.studentFields?.evaluations,
        attendanceHistory: payload.studentFields?.attendanceHistory,
        pointsHistory: payload.studentFields?.pointsHistory,
        username: effectiveUsername || undefined,
        updatedAt: nowIso,
      });
      ops.push({
        type: 'update',
        ref: doc(db, 'workspaces', workspaceId, 'students', linkedProfileId),
        data: studentPatch,
      });
    }
  } else if (willBeStudent) {
    const createdAt = String(
      oldProfileData?.createdAt || accData?.createdAt || oldDirData?.createdAt || nowIso
    );
    const gender = (payload.gender || (oldProfileData?.gender as Gender) || 'ذكر') as Gender;
    const avatarUrl =
      payload.avatarUrl !== undefined
        ? payload.avatarUrl
        : String(oldProfileData?.avatarUrl || '');
    const studentDoc: Student = {
      id: linkedProfileId,
      workspaceId,
      fullName: nextFullName,
      grade: String(payload.assignedGrade?.trim() || oldProfileData?.assignedGrade || defaultGrade),
      gender,
      birthDate: '',
      phone: nextPhone,
      parentPhone: nextPhone,
      address: '',
      avatarUrl,
      points: 0,
      badges: [],
      evaluations: { memoryVerse: 80, bibleQuiz: 80, behavior: 90, attendanceRate: 100 },
      attendanceHistory: [],
      pointsHistory: [],
      username: effectiveUsername,
      createdAt,
      updatedAt: nowIso,
    };
    ops.push({
      type: 'delete',
      ref: doc(db, 'workspaces', workspaceId, 'servants', linkedProfileId),
    });
    ops.push({
      type: 'set',
      ref: doc(db, 'workspaces', workspaceId, 'students', linkedProfileId),
      data: { ...studentDoc },
    });
  } else {
    const createdAt = String(
      oldProfileData?.createdAt || accData?.createdAt || oldDirData?.createdAt || nowIso
    );
    const gender = (payload.gender || (oldProfileData?.gender as Gender) || 'ذكر') as Gender;
    const avatarUrl =
      payload.avatarUrl !== undefined
        ? payload.avatarUrl
        : String(oldProfileData?.avatarUrl || '');
    const servantDoc: Servant = {
      id: linkedProfileId,
      workspaceId,
      fullName: nextFullName,
      role: nextRole as 'head_servant' | 'assistant_head' | 'servant',
      phone: nextPhone,
      assignedGrade: String(payload.assignedGrade?.trim() || oldProfileData?.grade || defaultGrade),
      gender,
      avatarUrl,
      username: effectiveUsername,
      bio: payload.bio !== undefined ? payload.bio.trim() : '',
      createdAt,
      updatedAt: nowIso,
    };
    ops.push({
      type: 'delete',
      ref: doc(db, 'workspaces', workspaceId, 'students', linkedProfileId),
    });
    ops.push({
      type: 'set',
      ref: doc(db, 'workspaces', workspaceId, 'servants', linkedProfileId),
      data: { ...servantDoc },
    });
    // Remove stale visitation records for student migrated to servant
    const staleVisSnap = await getDocs(
      query(
        collection(db, 'workspaces', workspaceId, 'visitationSchedules'),
        where('studentId', '==', linkedProfileId)
      )
    ).catch(() => null);
    if (staleVisSnap) {
      staleVisSnap.docs.forEach((vDoc) => ops.push({ type: 'delete', ref: vDoc.ref }));
    }
  }

  // 2. Workspace Account document
  if (accData) {
    if (payload.restrictSelfFields) {
      ops.push({
        type: 'update',
        ref: doc(db, 'workspaces', workspaceId, 'accounts', accData.id),
        data: {
          fullName: nextFullName,
          phone: nextPhone,
          updatedAt: nowIso,
        },
      });
    } else if (!includeRoleAndStatus && wasStudent && willBeStudent) {
      ops.push({
        type: 'update',
        ref: doc(db, 'workspaces', workspaceId, 'accounts', accData.id),
        data: stripUndefined({
          username: effectiveUsername || undefined,
          fullName: nextFullName,
          phone: nextPhone,
          updatedAt: nowIso,
        }),
      });
    } else {
      ops.push({
        type: 'update',
        ref: doc(db, 'workspaces', workspaceId, 'accounts', accData.id),
        data: stripUndefined({
          username: effectiveUsername || undefined,
          fullName: nextFullName,
          phone: nextPhone,
          role: nextRole,
          isActive: nextIsActive,
          updatedAt: nowIso,
        }),
      });
    }
  }

  // 3. globalUsers & globalUsers/private/info (safe check prevents batch failure on legacy missing docs)
  const [globalUserSnap, globalUserPrivSnap] = await Promise.all([
    getDoc(doc(db, 'globalUsers', userId)).catch(() => null),
    getDoc(doc(db, 'globalUsers', userId, 'private', 'info')).catch(() => null),
  ]);

  if (globalUserSnap?.exists()) {
    if (payload.restrictSelfFields) {
      ops.push({
        type: 'update',
        ref: doc(db, 'globalUsers', userId),
        data: {
          fullName: nextFullName,
          updatedAt: nowIso,
        },
      });
    } else if (!includeRoleAndStatus && wasStudent && willBeStudent) {
      ops.push({
        type: 'update',
        ref: doc(db, 'globalUsers', userId),
        data: stripUndefined({
          username: effectiveUsername || undefined,
          fullName: nextFullName,
          updatedAt: nowIso,
        }),
      });
    } else {
      ops.push({
        type: 'update',
        ref: doc(db, 'globalUsers', userId),
        data: stripUndefined({
          username: effectiveUsername || undefined,
          fullName: nextFullName,
          role: nextRole,
          status: nextStatus,
          updatedAt: nowIso,
        }),
      });
    }
  }

  if (globalUserPrivSnap?.exists()) {
    ops.push({
      type: 'update',
      ref: doc(db, 'globalUsers', userId, 'private', 'info'),
      data: {
        phone: nextPhone,
      },
    });
  }

  // 4. loginDirectory (+ phoneProofVerifier recomputation & key rotation)
  if (oldDirData) {
    const normPhone = normalizePhone(nextPhone);
    const nextPhoneProofVerifier = normPhone
      ? await sha256Hex(await derivePhoneProof(oldDirData.salt, normPhone))
      : '';

    if (usernameChanged && newLoginKey) {
      const nextDirEntry: LoginDirectoryEntry = stripUndefined({
        loginKey: newLoginKey,
        userId,
        username: effectiveUsername,
        role: nextRole,
        workspaceId: oldDirData.workspaceId,
        fullName: nextFullName,
        status: nextStatus,
        mustChangePassword: oldDirData.mustChangePassword,
        linkedProfileId: oldDirData.linkedProfileId,
        salt: oldDirData.salt,
        passwordHash: oldDirData.passwordHash,
        claimVerifier: oldDirData.claimVerifier,
        phoneProofVerifier: nextPhoneProofVerifier,
        lastResetProof: oldDirData.lastResetProof || undefined,
        createdAt: oldDirData.createdAt,
        updatedAt: nowIso,
      });
      ops.push({
        type: 'set',
        ref: doc(db, 'loginDirectory', newLoginKey),
        data: { ...nextDirEntry },
      });
      ops.push({
        type: 'delete',
        ref: doc(db, 'loginDirectory', oldLoginKey),
      });
    } else if (oldLoginKey) {
      if (payload.restrictSelfFields || (!includeRoleAndStatus && wasStudent && willBeStudent)) {
        ops.push({
          type: 'update',
          ref: doc(db, 'loginDirectory', oldLoginKey),
          data: {
            fullName: nextFullName,
            phoneProofVerifier: nextPhoneProofVerifier,
            updatedAt: nowIso,
          },
        });
      } else {
        ops.push({
          type: 'update',
          ref: doc(db, 'loginDirectory', oldLoginKey),
          data: {
            fullName: nextFullName,
            role: nextRole,
            status: nextStatus,
            phoneProofVerifier: nextPhoneProofVerifier,
            updatedAt: nowIso,
          },
        });
      }
    }
  }

  // 5. Parent Workspace metadata (headServantName / headServantId / studentCount / servantCount)
  if (wsData) {
    const wsPatch: Record<string, unknown> = {};
    if (wasStudent !== willBeStudent) {
      if (willBeStudent) {
        wsPatch.studentCount = increment(1);
        wsPatch.servantCount = increment(-1);
      } else {
        wsPatch.studentCount = increment(-1);
        wsPatch.servantCount = increment(1);
      }
    }
    if (nextRole === 'head_servant') {
      wsPatch.headServantId = linkedProfileId;
      wsPatch.headServantName = nextFullName;
    } else if (wsData.headServantId === linkedProfileId) {
      let replacementHead: { id: string; fullName: string } | null = null;
      try {
        const headsSnap = await getDocs(
          query(
            collection(db, 'workspaces', workspaceId, 'servants'),
            where('role', '==', 'head_servant')
          )
        );
        const otherHead = headsSnap.docs
          .map((d) => d.data() as Servant)
          .find((s) => s.id !== linkedProfileId);
        if (otherHead) {
          replacementHead = { id: otherHead.id, fullName: otherHead.fullName };
        }
      } catch {
        // fallback to clearing stale head metadata
      }
      wsPatch.headServantId = replacementHead?.id || '';
      wsPatch.headServantName = replacementHead?.fullName || '';
    }
    if (Object.keys(wsPatch).length > 0) {
      wsPatch.updatedAt = nowIso;
      ops.push({
        type: 'update',
        ref: doc(db, 'workspaces', workspaceId),
        data: wsPatch,
      });
    }
  }

  // 6. Optional Servant Audit Log
  if (payload.auditLog) {
    const logId = sanitizeId('log');
    const log: ServantLog = {
      id: logId,
      workspaceId,
      servantId: linkedProfileId,
      servantName: nextFullName,
      action: payload.auditLog.action,
      details: payload.auditLog.details,
      createdAt: nowIso,
    };
    ops.push({
      type: 'set',
      ref: doc(db, 'workspaces', workspaceId, 'servantLogs', logId),
      data: log as unknown as Record<string, unknown>,
    });
  }

  // 7. Keep current anonymous Firebase activeSession + workspace member doc synced if editing self
  const fbUser = auth.currentUser;
  if (fbUser && fbUser.isAnonymous && oldDirData) {
    try {
      const sessionSnap = await getDoc(doc(db, 'activeSessions', fbUser.uid));
      if (sessionSnap.exists()) {
        const sData = sessionSnap.data() as ActiveSession;
        if (sData.userId === userId) {
          const targetLoginKey = newLoginKey || sData.loginKey;
          ops.push({
            type: 'set',
            ref: doc(db, 'activeSessions', fbUser.uid),
            data: {
              uid: fbUser.uid,
              userId: sData.userId,
              loginKey: targetLoginKey,
              role: nextRole,
              workspaceId: sData.workspaceId,
              fullName: nextFullName,
              linkedProfileId: sData.linkedProfileId,
              claimProof: sData.claimProof,
              createdAt: sData.createdAt,
              updatedAt: nowIso,
            },
          });
          if (sData.workspaceId === workspaceId && (nextRole !== sData.role || usernameChanged)) {
            const memberSnap = await getDoc(
              doc(db, 'workspaces', workspaceId, 'members', fbUser.uid)
            ).catch(() => null);
            const existingCreated = memberSnap?.exists()
              ? String((memberSnap.data() as { createdAt?: string }).createdAt || nowIso)
              : sData.createdAt;
            ops.push({
              type: 'set',
              ref: doc(db, 'workspaces', workspaceId, 'members', fbUser.uid),
              data: {
                uid: fbUser.uid,
                workspaceId,
                role: nextRole,
                linkedProfileId: sData.linkedProfileId,
                userId: sData.userId,
                loginKey: targetLoginKey,
                claimProof: sData.claimProof,
                createdAt: existingCreated,
              },
            });
          }
        }
      }
    } catch {
      // ignore session sync check errors
    }
  }

  try {
    await commitBatchOps(ops);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `workspaces/${workspaceId}/accounts/acc_${linkedProfileId}`);
  }
}

export async function updateServantInFirestore(
  workspaceId: string,
  servant: Servant,
  actor: SessionUser,
  isAdmin: boolean,
  originalUsername?: string
): Promise<void> {
  const canEditAdminFields = isAdmin || actor.role === 'environment_owner';
  const cleanOldUser = (originalUsername ?? servant.username ?? '').trim();
  const cleanNewUser = (servant.username ?? '').trim();

  await syncUnifiedAccountAcrossFirestore({
    workspaceId,
    linkedProfileId: servant.id,
    oldUsername: cleanOldUser,
    currentRole: servant.role,
    fullName: servant.fullName.trim(),
    phone: servant.phone.trim(),
    username: canEditAdminFields && cleanNewUser ? cleanNewUser : undefined,
    role: canEditAdminFields ? servant.role : undefined,
    assignedGrade: canEditAdminFields ? servant.assignedGrade.trim() : undefined,
    avatarUrl: servant.avatarUrl || '',
    bio: servant.bio.trim(),
    restrictSelfFields: !canEditAdminFields,
    includeRoleAndStatus: canEditAdminFields,
    auditLog: {
      actorName: actor.fullName,
      action:
        canEditAdminFields && actor.linkedProfileId !== servant.id
          ? 'تحديث إداري لملف خادم'
          : 'تحديث الملف الشخصي للخادم',
      details: `قام ${actor.fullName} بتحديث بيانات ملف ${servant.fullName.trim()}.`,
    },
  });
}

export async function resetWorkspaceAccountPasswordInFirestore(
  workspaceId: string,
  account: WorkspaceAccount,
  tempPassword: string
): Promise<void> {
  const cleanPass = tempPassword.trim();
  if (cleanPass.length < 6) {
    throw new Error('كلمة المرور المؤقتة يجب أن لا تقل عن 6 أحرف.');
  }

  const loginKey = toLoginKey(account.username);
  let userId = `usr_${account.linkedProfileId}`;
  let hasDir = false;
  try {
    const dirSnap = await getDoc(doc(db, 'loginDirectory', loginKey));
    if (dirSnap.exists()) {
      hasDir = true;
      userId = String(dirSnap.data().userId || userId);
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `loginDirectory/${loginKey}`);
  }

  if (!hasDir) {
    throw new Error(
      `لم يتم العثور على بيانات تسجيل الدخول للحساب (${account.username}). يرجى مزامنة الحسابات أو إعادة حفظ اسم المستخدم أولاً قبل تعيين كلمة مرور جديدة.`
    );
  }

  const nowIso = new Date().toISOString();
  const creds = await computeCredentialHashes(cleanPass, userId, account.phone || '');

  try {
    const [globalSnap, privSnap] = await Promise.all([
      getDoc(doc(db, 'globalUsers', userId)).catch(() => null),
      getDoc(doc(db, 'globalUsers', userId, 'private', 'info')).catch(() => null),
    ]);
    const batch = writeBatch(db);
    batch.update(doc(db, 'loginDirectory', loginKey), {
      salt: creds.salt,
      passwordHash: creds.passwordHash,
      claimVerifier: creds.claimVerifier,
      phoneProofVerifier: creds.phoneProofVerifier,
      mustChangePassword: true,
      updatedAt: nowIso,
    });
    batch.update(doc(db, 'workspaces', workspaceId, 'accounts', account.id), {
      mustChangePassword: true,
      updatedAt: nowIso,
    });
    if (globalSnap?.exists()) {
      batch.update(doc(db, 'globalUsers', userId), {
        mustChangePassword: true,
        updatedAt: nowIso,
      });
    }
    if (privSnap?.exists()) {
      batch.update(doc(db, 'globalUsers', userId, 'private', 'info'), {
        salt: creds.salt,
        passwordHash: creds.passwordHash,
        mustChangePassword: true,
      });
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `loginDirectory/${loginKey}`);
  }
}

export async function updateWorkspaceAccountUsernameInFirestore(
  workspaceId: string,
  account: WorkspaceAccount,
  newUsername: string
): Promise<void> {
  const cleanNew = newUsername.trim();
  const cleanOld = account.username.trim();
  if (cleanNew.length < 2 || cleanNew.length > 64) {
    throw new Error('اسم المستخدم يجب أن يكون بين حرفين و64 حرفاً.');
  }
  if (cleanNew === cleanOld) return;

  await syncUnifiedAccountAcrossFirestore({
    workspaceId,
    linkedProfileId: account.linkedProfileId,
    oldUsername: cleanOld,
    currentRole: account.role,
    username: cleanNew,
    includeRoleAndStatus: true,
  });
}

export async function reviewChangeRequestInFirestore(
  workspaceId: string,
  changeRequest: ChangeRequest,
  status: 'approved' | 'rejected',
  reviewerName: string,
  student?: Student
): Promise<void> {
  const nowIso = new Date().toISOString();
  try {
    if (status === 'approved' && student) {
      const fieldMap: Record<string, keyof Student> = {
        'الاسم الكامل': 'fullName',
        'رقم الهاتف': 'phone',
        'رقم ولي الأمر': 'parentPhone',
        'العنوان': 'address',
        'تاريخ الميلاد': 'birthDate',
      };
      const key = fieldMap[changeRequest.field];
      if (key) {
        const updatedStudent: Student = {
          ...student,
          [key]: changeRequest.newValue,
        };
        await updateStudentInFirestore(workspaceId, updatedStudent, student.username);
      }
    }

    await updateDoc(doc(db, 'workspaces', workspaceId, 'changeRequests', changeRequest.id), {
      status,
      reviewedBy: reviewerName,
      reviewedAt: nowIso,
    });
  } catch (err) {
    handleFirestoreError(
      err,
      OperationType.UPDATE,
      `workspaces/${workspaceId}/changeRequests/${changeRequest.id}`
    );
  }
}

export async function submitChangeRequestInFirestore(
  workspaceId: string,
  student: Student,
  reqData: { field: string; oldValue: string; newValue: string; reason: string },
  requesterUsername: string
): Promise<void> {
  const id = sanitizeId('chg');
  const nowIso = new Date().toISOString();
  const uid = auth.currentUser?.uid || '';

  try {
    await setDoc(doc(db, 'workspaces', workspaceId, 'changeRequests', id), {
      id,
      workspaceId,
      studentId: student.id,
      studentName: student.fullName,
      ownerUid: uid,
      requestedByUsername: requesterUsername,
      field: reqData.field,
      oldValue: reqData.oldValue,
      newValue: reqData.newValue.trim(),
      reason: reqData.reason.trim(),
      status: 'pending',
      createdAt: nowIso,
    });
  } catch (err) {
    handleFirestoreError(
      err,
      OperationType.CREATE,
      `workspaces/${workspaceId}/changeRequests/${id}`
    );
  }
}

export async function updateWorkspaceSettingsInFirestore(
  workspaceId: string,
  settings: {
    churchName: string;
    className: string;
    stageConfig: string;
    grades: string[];
    stages: WorkspaceStage[];
    verse: string;
    logoUrl: string;
  }
): Promise<void> {
  const nowIso = new Date().toISOString();
  try {
    await updateDoc(doc(db, 'workspaces', workspaceId), {
      churchName: settings.churchName.trim(),
      className: settings.className.trim(),
      stageConfig: settings.stageConfig,
      grades: settings.grades,
      stages: settings.stages,
      verse: settings.verse.trim(),
      logoUrl: settings.logoUrl || '',
      updatedAt: nowIso,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `workspaces/${workspaceId}`);
  }
}

// ============================================================================
// 4-TIER REAL-TIME CHAT HUB
// ============================================================================

export function subscribeChatChannels(
  currentUser: SessionUser,
  workspaceId: string | undefined,
  onChannels: (channels: EnvironmentChatChannel[]) => void,
  onHeadServants: (headServants: HeadServantSummary[]) => void,
  onError: (err: unknown) => void
): Unsubscribe {
  const isOwner = currentUser.role === 'environment_owner';

  if (isOwner) {
    let allChannels: EnvironmentChatChannel[] = [];
    let allWorkspaces: Workspace[] = [];
    let headUsers: Record<string, unknown>[] = [];

    const emitHeadServants = () => {
      const wsMap = new Map(allWorkspaces.map((w) => [w.id, w]));
      const summaries: HeadServantSummary[] = headUsers
        .map((u) => {
          const wsId = String(u.workspaceId || '');
          const ws = wsMap.get(wsId);
          return {
            id: String(u.id || ''),
            fullName: String(u.fullName || ''),
            username: String(u.username || ''),
            phone: '',
            workspaceId: wsId,
            className: ws?.className || '',
            churchName: ws?.churchName || '',
            status: (u.status as AccountStatus) || 'active',
          };
        })
        .filter((h) => h.id && h.workspaceId);
      onHeadServants(summaries);
    };

    const u1 = onSnapshot(
      collection(db, 'environmentChat'),
      (snap) => {
        allChannels = snap.docs
          .map((d) => d.data() as EnvironmentChatChannel)
          .sort((a, b) => (b.lastMessageAt || '').localeCompare(a.lastMessageAt || ''));
        onChannels(allChannels);
      },
      (err) => {
        onError(err);
        logFirestoreError(err, OperationType.LIST, 'environmentChat');
      }
    );

    const u2 = onSnapshot(
      collection(db, 'workspaces'),
      (snap) => {
        allWorkspaces = snap.docs.map((d) => d.data() as Workspace);
        emitHeadServants();
      },
      (err) => logFirestoreError(err, OperationType.LIST, 'workspaces')
    );

    const u3 = onSnapshot(
      query(collection(db, 'globalUsers'), where('role', 'in', ['head_servant', 'assistant_head'])),
      (snap) => {
        headUsers = snap.docs.map((d) => d.data() as Record<string, unknown>);
        emitHeadServants();
      },
      (err) => logFirestoreError(err, OperationType.LIST, 'globalUsers')
    );

    return () => {
      u1();
      u2();
      u3();
    };
  }

  onHeadServants([]);
  const channelMap = new Map<string, EnvironmentChatChannel>();
  const unsubs: Unsubscribe[] = [];
  const customGroupUnsubs = new Map<string, Unsubscribe>();

  const emitChannels = () => {
    const list = Array.from(channelMap.values()).sort((a, b) =>
      (b.lastMessageAt || '').localeCompare(a.lastMessageAt || '')
    );
    onChannels(list);
  };

  const watchChannelDoc = (channelId: string, storeMap = channelMap) => {
    return onSnapshot(
      doc(db, 'environmentChat', channelId),
      (snap) => {
        if (snap.exists()) {
          storeMap.set(channelId, snap.data() as EnvironmentChatChannel);
        } else {
          storeMap.delete(channelId);
        }
        emitChannels();
      },
      () => {
        // Channel might not exist yet or user was removed from group
        storeMap.delete(channelId);
        emitChannels();
      }
    );
  };

  if (currentUser.role === 'applicant') {
    unsubs.push(watchChannelDoc(`direct_${currentUser.id}`));
  } else if (currentUser.role === 'head_servant' || currentUser.role === 'assistant_head') {
    const targetWsId = workspaceId || currentUser.workspaceId;
    unsubs.push(watchChannelDoc('global_leaders'));
    unsubs.push(watchChannelDoc(`direct_${currentUser.id}`));
    if (targetWsId) {
      unsubs.push(watchChannelDoc(`ws_chat_${targetWsId}`));
      unsubs.push(
        onSnapshot(
          doc(db, 'workspaces', targetWsId),
          (wsSnap) => {
            if (!wsSnap.exists()) return;
            const ws = wsSnap.data() as Workspace;
            const groupIds = Array.isArray(ws.customGroupIds) ? ws.customGroupIds : [];
            const nextSet = new Set(groupIds);

            for (const [gid, unsub] of customGroupUnsubs.entries()) {
              if (!nextSet.has(gid)) {
                unsub();
                customGroupUnsubs.delete(gid);
                channelMap.delete(gid);
              }
            }
            for (const gid of groupIds) {
              if (!customGroupUnsubs.has(gid)) {
                customGroupUnsubs.set(gid, watchChannelDoc(gid));
              }
            }
            emitChannels();
          },
          (err) => {
            onError(err);
            logFirestoreError(err, OperationType.GET, `workspaces/${targetWsId}`);
          }
        )
      );
    }
  } else if (currentUser.role === 'servant') {
    const targetWsId = workspaceId || currentUser.workspaceId;
    if (targetWsId) {
      unsubs.push(watchChannelDoc(`ws_chat_${targetWsId}`));
    }
  }

  return () => {
    for (const u of unsubs) u();
    for (const u of customGroupUnsubs.values()) u();
  };
}

export function subscribeChannelMessages(
  channelId: string,
  onMessages: (messages: EnvironmentChatMessage[]) => void,
  onError: (err: unknown) => void
): Unsubscribe {
  const q = query(
    collection(db, 'environmentChat', channelId, 'messages'),
    orderBy('createdAt', 'asc')
  );
  return onSnapshot(
    q,
    (snap) => {
      const msgs = snap.docs.map((d) => d.data() as EnvironmentChatMessage);
      onMessages(msgs);
    },
    (err) => {
      onError(err);
      logFirestoreError(err, OperationType.LIST, `environmentChat/${channelId}/messages`);
    }
  );
}

export async function sendChatMessageInFirestore(
  channel: EnvironmentChatChannel,
  text: string,
  currentUser: SessionUser,
  senderWorkspaceName?: string
): Promise<void> {
  const cleanText = text.trim();
  if (!cleanText) return;
  if ((channel.id === 'global_leaders' || channel.isBroadcast) && currentUser.role !== 'environment_owner') {
    throw new Error('هذه القناة مخصصة لإشعارات وتنبيهات إدارة المنصة فقط.');
  }

  const uid = auth.currentUser?.uid || currentUser.id;
  const msgId = sanitizeId('msg');
  const nowIso = new Date().toISOString();

  const msg: EnvironmentChatMessage & { senderUid: string } = {
    id: msgId,
    channelId: channel.id,
    senderUid: uid,
    senderId: currentUser.id,
    senderName: currentUser.fullName,
    senderRole: currentUser.role,
    senderWorkspaceName:
      senderWorkspaceName ||
      (currentUser.role === 'environment_owner' ? 'الإدارة المركزية للمنصة' : ''),
    text: cleanText,
    createdAt: nowIso,
  };

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'environmentChat', channel.id, 'messages', msgId), msg);
    batch.update(doc(db, 'environmentChat', channel.id), {
      lastMessage: cleanText.slice(0, 500),
      lastMessageAt: nowIso,
    });
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `environmentChat/${channel.id}/messages/${msgId}`);
  }
}

export async function createCustomGroupInFirestore(
  title: string,
  memberIds: string[],
  headServants: HeadServantSummary[],
  currentUser: SessionUser
): Promise<EnvironmentChatChannel> {
  const cleanTitle = title.trim();
  if (!cleanTitle) throw new Error('يرجى إدخال اسم المجموعة.');
  if (memberIds.length === 0) throw new Error('يرجى اختيار أمين فصل واحد على الأقل للمجموعة.');

  const uniqueMemberIds = Array.from(new Set(memberIds));
  const groupId = sanitizeId('ch_grp');
  const msgId = sanitizeId('msg');
  const nowIso = new Date().toISOString();
  const uid = auth.currentUser?.uid || 'owner_root';

  const channel: EnvironmentChatChannel = {
    id: groupId,
    type: 'group',
    title: cleanTitle,
    isBroadcast: false,
    isCustomGroup: true,
    memberIds: uniqueMemberIds,
    createdBy: currentUser.id,
    createdAt: nowIso,
    lastMessage: `تم إنشاء مجموعة «${cleanTitle}» (${uniqueMemberIds.length} أعضاء).`,
    lastMessageAt: nowIso,
  };

  const ops: BatchOp[] = [
    { type: 'set', ref: doc(db, 'environmentChat', groupId), data: { ...channel } },
    {
      type: 'set',
      ref: doc(db, 'environmentChat', groupId, 'messages', msgId),
      data: {
        id: msgId,
        channelId: groupId,
        senderUid: uid,
        senderId: currentUser.id,
        senderName: currentUser.fullName,
        senderRole: 'environment_owner',
        senderWorkspaceName: 'الإدارة المركزية للمنصة',
        text: `تم إنشاء مجموعة «${cleanTitle}» وإضافة أمناء الفصول المختارين.`,
        createdAt: nowIso,
        isSystem: true,
      },
    },
  ];

  const hsById = new Map(headServants.map((h) => [h.id, h]));
  for (const mId of uniqueMemberIds) {
    const hs = hsById.get(mId);
    if (hs?.workspaceId) {
      ops.push({
        type: 'update',
        ref: doc(db, 'workspaces', hs.workspaceId),
        data: { customGroupIds: arrayUnion(groupId), updatedAt: nowIso },
      });
    }
  }

  try {
    await commitBatchOps(ops);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `environmentChat/${groupId}`);
  }

  return channel;
}

export async function updateCustomGroupInFirestore(
  channel: EnvironmentChatChannel,
  updates: { title?: string; memberIds?: string[] },
  headServants: HeadServantSummary[]
): Promise<EnvironmentChatChannel> {
  const nowIso = new Date().toISOString();
  const nextTitle = updates.title !== undefined ? updates.title.trim() : channel.title;
  const prevMembers = Array.isArray(channel.memberIds) ? channel.memberIds : [];
  const nextMembers =
    updates.memberIds !== undefined ? Array.from(new Set(updates.memberIds)) : prevMembers;

  const ops: BatchOp[] = [
    {
      type: 'update',
      ref: doc(db, 'environmentChat', channel.id),
      data: {
        title: nextTitle,
        memberIds: nextMembers,
      },
    },
  ];

  if (updates.memberIds !== undefined) {
    const prevSet = new Set(prevMembers);
    const nextSet = new Set(nextMembers);
    const hsById = new Map(headServants.map((h) => [h.id, h]));

    for (const addedId of nextMembers) {
      if (!prevSet.has(addedId)) {
        const hs = hsById.get(addedId);
        if (hs?.workspaceId) {
          ops.push({
            type: 'update',
            ref: doc(db, 'workspaces', hs.workspaceId),
            data: { customGroupIds: arrayUnion(channel.id), updatedAt: nowIso },
          });
        }
      }
    }
    for (const removedId of prevMembers) {
      if (!nextSet.has(removedId)) {
        const hs = hsById.get(removedId);
        if (hs?.workspaceId) {
          ops.push({
            type: 'update',
            ref: doc(db, 'workspaces', hs.workspaceId),
            data: { customGroupIds: arrayRemove(channel.id), updatedAt: nowIso },
          });
        }
      }
    }
  }

  try {
    await commitBatchOps(ops);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `environmentChat/${channel.id}`);
  }

  return {
    ...channel,
    title: nextTitle,
    memberIds: nextMembers,
  };
}

export async function deleteCustomGroupInFirestore(
  channel: EnvironmentChatChannel,
  headServants: HeadServantSummary[]
): Promise<void> {
  const nowIso = new Date().toISOString();
  const ops: BatchOp[] = [];
  const hsById = new Map(headServants.map((h) => [h.id, h]));

  for (const mId of channel.memberIds || []) {
    const hs = hsById.get(mId);
    if (hs?.workspaceId) {
      ops.push({
        type: 'update',
        ref: doc(db, 'workspaces', hs.workspaceId),
        data: { customGroupIds: arrayRemove(channel.id), updatedAt: nowIso },
      });
    }
  }

  try {
    const msgsSnap = await getDocs(collection(db, 'environmentChat', channel.id, 'messages'));
    msgsSnap.docs.forEach((m) => ops.push({ type: 'delete', ref: m.ref }));
    ops.push({ type: 'delete', ref: doc(db, 'environmentChat', channel.id) });
    await commitBatchOps(ops);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `environmentChat/${channel.id}`);
  }
}

export interface SSOTReconciliationResult {
  fixedWorkspaces: number;
  fixedAccounts: number;
  totalFixes: number;
}

/**
 * Safely reconciles drift between workspace parent metadata (headServantId,
 * headServantName, servantCount, studentCount) and the 5 user collections
 * (servants, accounts, students, globalUsers, globalUsers/private/info, loginDirectory).
 * Only writes documents that are actually out of sync.
 */
export async function reconcileAllWorkspacesSSOTInFirestore(
  workspaces: Workspace[]
): Promise<SSOTReconciliationResult> {
  let fixedWorkspaces = 0;
  let fixedAccounts = 0;
  const ops: BatchOp[] = [];
  const nowIso = new Date().toISOString();

  for (const ws of workspaces) {
    const [servantsSnap, accountsSnap, studentsSnap] = await Promise.all([
      getDocs(collection(db, 'workspaces', ws.id, 'servants')),
      getDocs(collection(db, 'workspaces', ws.id, 'accounts')),
      getDocs(collection(db, 'workspaces', ws.id, 'students')),
    ]);

    const servants = servantsSnap.docs.map((d) => d.data() as Servant);
    const accounts = accountsSnap.docs.map((d) => d.data() as WorkspaceAccount);
    const students = studentsSnap.docs.map((d) => d.data() as Student);

    const accByProfileId = new Map<string, WorkspaceAccount>();
    for (const acc of accounts) {
      if (acc.linkedProfileId) accByProfileId.set(acc.linkedProfileId, acc);
    }

    // 1. Reconcile Servants <-> Accounts <-> globalUsers <-> loginDirectory
    for (const srv of servants) {
      const acc = accByProfileId.get(srv.id);
      if (!acc) continue;

      // Profile doc (servants) is the SSOT for identity fields; password resets only bump accounts.updatedAt
      const authName = (srv.fullName || acc.fullName || '').trim();
      const authPhone = (srv.phone !== undefined ? srv.phone : acc.phone || '').trim();
      const authUsername = (srv.username || acc.username || '').trim();
      const authRole = (srv.role || (acc.role !== 'student' ? acc.role : 'servant')) as
        | 'head_servant'
        | 'assistant_head'
        | 'servant';

      const srvDrift =
        srv.fullName !== authName ||
        (srv.phone || '') !== authPhone ||
        (srv.username || '') !== authUsername ||
        srv.role !== authRole;

      const accDrift =
        acc.fullName !== authName ||
        (acc.phone || '') !== authPhone ||
        (acc.username || '') !== authUsername ||
        acc.role !== authRole;

      let accountHadFix = false;

      if (srvDrift) {
        ops.push({
          type: 'update',
          ref: doc(db, 'workspaces', ws.id, 'servants', srv.id),
          data: {
            fullName: authName,
            phone: authPhone,
            username: authUsername,
            role: authRole,
            updatedAt: nowIso,
          },
        });
        accountHadFix = true;
      }
      if (accDrift) {
        ops.push({
          type: 'update',
          ref: doc(db, 'workspaces', ws.id, 'accounts', acc.id),
          data: {
            fullName: authName,
            phone: authPhone,
            username: authUsername,
            role: authRole,
            updatedAt: nowIso,
          },
        });
        accountHadFix = true;
      }

      // Check linked loginDirectory & globalUsers even if servants & accounts already agree
      const oldUserCandidates = Array.from(
        new Set([srv.username?.trim(), acc.username?.trim(), authUsername].filter(Boolean))
      );
      let resolvedUserId = `usr_${srv.id}`;
      let foundDir: LoginDirectoryEntry | null = null;
      let foundDirKey = '';

      for (const candidate of oldUserCandidates) {
        const key = toLoginKey(candidate);
        const snap = await getDoc(doc(db, 'loginDirectory', key)).catch(() => null);
        if (snap?.exists()) {
          foundDir = snap.data() as LoginDirectoryEntry;
          foundDirKey = key;
          resolvedUserId = foundDir.userId || resolvedUserId;
          break;
        }
      }

      const [guSnap, privSnap] = await Promise.all([
        getDoc(doc(db, 'globalUsers', resolvedUserId)).catch(() => null),
        getDoc(doc(db, 'globalUsers', resolvedUserId, 'private', 'info')).catch(() => null),
      ]);

      if (guSnap?.exists()) {
        const guData = guSnap.data() as GlobalUser;
        if (
          guData.fullName !== authName ||
          guData.username !== authUsername ||
          guData.role !== authRole
        ) {
          ops.push({
            type: 'update',
            ref: doc(db, 'globalUsers', resolvedUserId),
            data: {
              fullName: authName,
              username: authUsername,
              role: authRole,
              updatedAt: nowIso,
            },
          });
          accountHadFix = true;
        }
      }

      if (privSnap?.exists()) {
        const privData = privSnap.data() as { phone?: string };
        if ((privData.phone || '') !== authPhone) {
          ops.push({
            type: 'update',
            ref: doc(db, 'globalUsers', resolvedUserId, 'private', 'info'),
            data: { phone: authPhone },
          });
          accountHadFix = true;
        }
      }

      if (foundDir && foundDirKey) {
        const newKey = authUsername ? toLoginKey(authUsername) : foundDirKey;
        const normPhone = normalizePhone(authPhone);
        const nextPhoneVerifier = normPhone
          ? await sha256Hex(await derivePhoneProof(foundDir.salt, normPhone))
          : '';
        if (newKey !== foundDirKey && authUsername) {
          const targetSnap = await getDoc(doc(db, 'loginDirectory', newKey)).catch(() => null);
          if (!targetSnap?.exists()) {
            const rotated: LoginDirectoryEntry = stripUndefined({
              ...foundDir,
              loginKey: newKey,
              username: authUsername,
              fullName: authName,
              role: authRole,
              phoneProofVerifier: nextPhoneVerifier,
              updatedAt: nowIso,
            });
            ops.push({ type: 'set', ref: doc(db, 'loginDirectory', newKey), data: { ...rotated } });
            ops.push({ type: 'delete', ref: doc(db, 'loginDirectory', foundDirKey) });
            accountHadFix = true;
          }
        } else if (
          foundDir.fullName !== authName ||
          foundDir.role !== authRole ||
          (foundDir.phoneProofVerifier || '') !== nextPhoneVerifier
        ) {
          ops.push({
            type: 'update',
            ref: doc(db, 'loginDirectory', foundDirKey),
            data: {
              fullName: authName,
              role: authRole,
              phoneProofVerifier: nextPhoneVerifier,
              updatedAt: nowIso,
            },
          });
          accountHadFix = true;
        }
      }

      if (accountHadFix) {
        // Reflect authoritative role/name in memory when checking workspace headServant below
        srv.fullName = authName;
        srv.phone = authPhone;
        srv.username = authUsername;
        srv.role = authRole;
        fixedAccounts += 1;
      }
    }

    // 2. Reconcile Students <-> Accounts
    for (const stu of students) {
      const acc = accByProfileId.get(stu.id);
      if (!acc) continue;
      const stuContactPhone = (stu.phone || stu.parentPhone || '').trim();
      const stuDrift =
        acc.fullName !== stu.fullName ||
        (acc.phone || '') !== stuContactPhone ||
        (acc.username || '') !== (stu.username || '');
      if (stuDrift && stu.fullName.trim()) {
        ops.push({
          type: 'update',
          ref: doc(db, 'workspaces', ws.id, 'accounts', acc.id),
          data: {
            fullName: stu.fullName.trim(),
            phone: stuContactPhone,
            username: (stu.username || acc.username || '').trim(),
            updatedAt: nowIso,
          },
        });
        fixedAccounts += 1;
      }
    }

    // 3. Reconcile Parent Workspace doc (headServantId, headServantName, servantCount, studentCount)
    const headCandidates = servants.filter((s) => s.role === 'head_servant');
    headCandidates.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
    const trueHead =
      headCandidates.find((s) => s.id === ws.headServantId) || headCandidates[0] || null;

    const expectedHeadId = trueHead?.id || '';
    const expectedHeadName = trueHead?.fullName?.trim() || '';
    const expectedServantCount = servants.length;
    const expectedStudentCount = students.length;

    const wsPatch: Record<string, unknown> = {};
    if ((ws.headServantId || '') !== expectedHeadId) {
      wsPatch.headServantId = expectedHeadId;
    }
    if ((ws.headServantName || '') !== expectedHeadName) {
      wsPatch.headServantName = expectedHeadName;
    }
    if ((ws.servantCount ?? -1) !== expectedServantCount) {
      wsPatch.servantCount = expectedServantCount;
    }
    if ((ws.studentCount ?? -1) !== expectedStudentCount) {
      wsPatch.studentCount = expectedStudentCount;
    }

    if (Object.keys(wsPatch).length > 0) {
      wsPatch.updatedAt = nowIso;
      ops.push({
        type: 'update',
        ref: doc(db, 'workspaces', ws.id),
        data: wsPatch,
      });
      fixedWorkspaces += 1;
    }
  }

  if (ops.length > 0) {
    try {
      await commitBatchOps(ops);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'workspaces/ssot-reconciliation');
    }
  }

  return {
    fixedWorkspaces,
    fixedAccounts,
    totalFixes: fixedWorkspaces + fixedAccounts,
  };
}

export async function updateWorkspaceActionPresetsInFirestore(
  workspaceId: string,
  actionPresets: ActionPreset[]
): Promise<void> {
  const sanitized = actionPresets.slice(0, 30).map((p) => ({
    id: String(p.id || sanitizeId('preset')),
    type: p.type === 'penalty' ? ('penalty' as const) : ('bonus' as const),
    points: Math.max(1, Number(p.points) || 1),
    reason: String(p.reason || '').trim(),
  }));

  try {
    await updateDoc(doc(db, 'workspaces', workspaceId), {
      actionPresets: sanitized,
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `workspaces/${workspaceId}`);
  }
}
