import * as XLSX from 'xlsx';
import type { Student, Workspace, WorkspaceStage } from '../types';
import { getCurrentOwnerFirebaseIdToken } from '../firebase';

let inMemorySessionToken: string | null = null;

export function setSessionToken(token: string | null): void {
  inMemorySessionToken = token;
}

export function getSessionToken(): string | null {
  return inMemorySessionToken;
}

export function clearSessionToken(): void {
  inMemorySessionToken = null;
}

export async function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const buildHeaders = async (tokenOverride?: string | null): Promise<Headers> => {
    const headers = new Headers(options.headers || {});
    if (!headers.has('Content-Type') && options.body && !(options.body instanceof FormData)) {
      headers.set('Content-Type', 'application/json');
    }
    const token = tokenOverride !== undefined ? tokenOverride : inMemorySessionToken;
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
    const fbIdToken = await getCurrentOwnerFirebaseIdToken();
    if (fbIdToken) {
      headers.set('X-Firebase-Id-Token', fbIdToken);
    }
    return headers;
  };

  let response = await fetch(url, {
    ...options,
    headers: await buildHeaders(),
  });

  if (response.status === 401 && !url.includes('/api/auth/')) {
    const fbIdToken = await getCurrentOwnerFirebaseIdToken();
    if (fbIdToken) {
      const refreshResp = await fetch('/api/auth/google-owner', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken: fbIdToken }),
      });
      if (refreshResp.ok) {
        const refreshed = (await refreshResp.json().catch(() => ({}))) as { token?: string };
        if (refreshed.token) {
          inMemorySessionToken = refreshed.token;
          response = await fetch(url, {
            ...options,
            headers: await buildHeaders(refreshed.token),
          });
        }
      }
    }
  }

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error((data as { error?: string }).error || 'حدث خطأ غير متوقع في الاتصال بالخادم.');
  }
  return data as T;
}

const COPTIC_EMBLEM_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
  <defs>
    <linearGradient id="bgGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#7A1523"/>
      <stop offset="100%" stop-color="#530B15"/>
    </linearGradient>
    <linearGradient id="goldGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#F6DF92"/>
      <stop offset="50%" stop-color="#D4AF37"/>
      <stop offset="100%" stop-color="#A46714"/>
    </linearGradient>
  </defs>
  <rect width="128" height="128" rx="28" fill="url(#bgGrad)"/>
  <rect x="7" y="7" width="114" height="114" rx="22" fill="none" stroke="url(#goldGrad)" stroke-width="2.5" stroke-opacity="0.85"/>
  <circle cx="64" cy="64" r="44" fill="none" stroke="url(#goldGrad)" stroke-width="1.5" stroke-dasharray="4 4" stroke-opacity="0.65"/>
  <path d="M58 24 L70 24 L67 54 L97 51 L97 63 L67 60 L70 102 L58 102 L61 60 L31 63 L31 51 L61 54 Z" fill="url(#goldGrad)"/>
  <circle cx="64" cy="57" r="10.5" fill="#7A1523" stroke="#FAF7F2" stroke-width="2.5"/>
  <circle cx="64" cy="57" r="4" fill="#D4AF37"/>
  <circle cx="64" cy="21" r="4" fill="#FAF7F2" stroke="#D4AF37" stroke-width="2"/>
  <circle cx="64" cy="105" r="4" fill="#FAF7F2" stroke="#D4AF37" stroke-width="2"/>
  <circle cx="28" cy="57" r="4" fill="#FAF7F2" stroke="#D4AF37" stroke-width="2"/>
  <circle cx="100" cy="57" r="4" fill="#FAF7F2" stroke="#D4AF37" stroke-width="2"/>
</svg>`;

export const DEFAULT_PLATFORM_EMBLEM = `data:image/svg+xml;utf8,${encodeURIComponent(COPTIC_EMBLEM_SVG)}`;

export function resolveLogoUrl(logoUrl?: string | null): string {
  const clean = (logoUrl || '').trim();
  if (
    !clean ||
    clean.startsWith('/src/assets/') ||
    clean.includes('coptic_platform_emblem')
  ) {
    return DEFAULT_PLATFORM_EMBLEM;
  }
  return clean;
}

export async function compressImageToDataUrl(
  file: File,
  maxWidth = 280,
  quality = 0.8,
  maxDataUrlBytes = 58 * 1024
): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        let currentMax = maxWidth;
        let currentQuality = quality;
        let result = '';

        for (let attempt = 0; attempt < 8; attempt++) {
          const scale = Math.min(1, currentMax / Math.max(img.width, img.height));
          const width = Math.max(1, Math.round(img.width * scale));
          const height = Math.max(1, Math.round(img.height * scale));
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            reject(new Error('تعذر معالجة الصورة.'));
            return;
          }
          ctx.fillStyle = '#FFFDF9';
          ctx.fillRect(0, 0, width, height);
          ctx.drawImage(img, 0, 0, width, height);
          result = canvas.toDataURL('image/jpeg', currentQuality);
          if (result.length <= maxDataUrlBytes) {
            resolve(result);
            return;
          }
          if (currentQuality > 0.42) {
            currentQuality = Math.max(0.38, Number((currentQuality - 0.14).toFixed(2)));
          } else {
            currentMax = Math.max(96, Math.round(currentMax * 0.72));
          }
        }
        resolve(result);
      };
      img.onerror = () => reject(new Error('ملف الصورة غير صالح.'));
      img.src = String(reader.result || '');
    };
    reader.onerror = () => reject(new Error('تعذر قراءة الملف.'));
    reader.readAsDataURL(file);
  });
}

export function buildWhatsAppUrl(phone: string, text: string): string {
  const digits = phone.replace(/\D+/g, '');
  let normalized = digits;
  if (digits.startsWith('01') && digits.length === 11) {
    normalized = `2${digits}`;
  } else if (digits.startsWith('00')) {
    normalized = digits.slice(2);
  }
  return `https://wa.me/${normalized}?text=${encodeURIComponent(text)}`;
}

export function formatArabicDate(isoDate: string): string {
  if (!isoDate) return '—';
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) return isoDate;
  return new Intl.DateTimeFormat('ar-EG', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }).format(parsed);
}

export function formatLiveArabicDate(dateStr: string): string {
  if (!dateStr) return '—';
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr.trim());
  const parsed = match
    ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
    : new Date(dateStr);
  if (Number.isNaN(parsed.getTime())) return dateStr;
  return new Intl.DateTimeFormat('ar-EG', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(parsed);
}

export function getWorkspaceStages(
  ws?: Pick<Workspace, 'stages' | 'grades' | 'stageConfig' | 'className'> | null
): WorkspaceStage[] {
  if (!ws) return [{ id: 'stg_1', name: 'المرحلة الأولى' }];
  if (Array.isArray(ws.stages) && ws.stages.length > 0) {
    const clean = ws.stages
      .filter((s) => s && typeof s.name === 'string' && s.name.trim())
      .map((s, idx) => ({
        id: (s.id || '').trim() || `stg_${idx + 1}`,
        name: s.name.trim(),
      }));
    if (clean.length > 0) return clean;
  }
  if (Array.isArray(ws.grades) && ws.grades.length > 0) {
    const clean = ws.grades.map((g) => String(g).trim()).filter(Boolean);
    if (clean.length > 0) {
      return clean.map((name, idx) => ({ id: `stg_${idx + 1}`, name }));
    }
  }
  if (ws.stageConfig) {
    const clean = ws.stageConfig
      .split(/[،,/]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (clean.length > 0) {
      return clean.map((name, idx) => ({ id: `stg_${idx + 1}`, name }));
    }
  }
  return [{ id: 'stg_1', name: ws.className?.trim() || 'المرحلة الأولى' }];
}

export function getWorkspaceStageNames(
  ws?: Pick<Workspace, 'stages' | 'grades' | 'stageConfig' | 'className'> | null
): string[] {
  return getWorkspaceStages(ws).map((s) => s.name);
}

export function formatArabicTime(isoDate: string): string {
  if (!isoDate) return '';
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) return '';
  return new Intl.DateTimeFormat('ar-EG', {
    hour: '2-digit',
    minute: '2-digit',
  }).format(parsed);
}

export function exportAttendanceToExcel(
  students: Student[],
  className: string,
  gradeFilter: string,
  sessionFilter: 'all' | 'mass' | 'sunday_school'
): void {
  const filtered =
    gradeFilter === 'all' ? students : students.filter((s) => s.grade === gradeFilter);

  const rows = filtered.map((s) => {
    const relevant =
      sessionFilter === 'all'
        ? s.attendanceHistory
        : s.attendanceHistory.filter((a) => a.sessionType === sessionFilter);
    const presentCount = relevant.filter((a) => a.status === 'present').length;
    const absentCount = relevant.filter((a) => a.status === 'absent').length;
    return {
      'الاسم الكامل': s.fullName,
      'المرحلة / الصف': s.grade,
      'النوع': s.gender,
      'هاتف ولي الأمر': s.parentPhone || s.phone || '—',
      'إجمالي النقاط': s.points,
      'نسبة الحضور %': `${s.evaluations.attendanceRate}%`,
      'مرات الحضور': presentCount,
      'مرات الغياب': absentCount,
      'اسم المستخدم': s.username,
    };
  });

  const ws = XLSX.utils.json_to_sheet(rows);
  ws['!cols'] = [
    { wch: 28 },
    { wch: 18 },
    { wch: 10 },
    { wch: 16 },
    { wch: 14 },
    { wch: 15 },
    { wch: 14 },
    { wch: 14 },
    { wch: 18 },
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'تقرير الحضور');
  const safeName = className.replace(/[^\u0600-\u06FFa-zA-Z0-9_-]/g, '_');
  XLSX.writeFile(wb, `تقرير_${safeName}_${new Date().toISOString().slice(0, 10)}.xlsx`);
}

export interface ImportedStudentRow {
  fullName: string;
  grade: string;
  gender: 'ذكر' | 'أنثى';
  hasExplicitGender?: boolean;
  birthDate: string;
  phone: string;
  parentPhone: string;
  address: string;
  username: string;
  tempPassword: string;
}

export type ImportMergeStatus = 'new' | 'update' | 'skip';

export interface ImportPreviewItem {
  rowIndex: number;
  status: ImportMergeStatus;
  fullName: string;
  grade: string;
  gender: 'ذكر' | 'أنثى';
  birthDate: string;
  phone: string;
  parentPhone: string;
  address: string;
  username: string;
  tempPassword: string;
  existingStudentId?: string;
  defaultedFields: string[];
  updatedFields: string[];
  skipReason?: string;
  updatePatch?: {
    phone?: string;
    parentPhone?: string;
    address?: string;
    birthDate?: string;
    grade?: string;
  };
}

export const DEFAULT_PLACEHOLDER_PHONE = '01000000000';
export const DEFAULT_PLACEHOLDER_ADDRESS = 'غير مسجل';

function normalizeHeaderKey(raw: string): string {
  return String(raw || '')
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[_\-\s]+/g, ' ');
}

export function normalizeArabicName(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ');
}

function isPlaceholderPhone(value: string): boolean {
  const clean = String(value || '').trim();
  if (!clean) return true;
  const digits = clean.replace(/\D+/g, '');
  return !digits || digits === DEFAULT_PLACEHOLDER_PHONE;
}

function isPlaceholderAddress(value: string): boolean {
  const clean = String(value || '').trim();
  return !clean || clean === DEFAULT_PLACEHOLDER_ADDRESS || clean === '-' || clean === '—';
}

function readCell(normalizedRow: Record<string, unknown>, aliases: string[]): unknown {
  for (const alias of aliases) {
    const key = normalizeHeaderKey(alias);
    if (key in normalizedRow) {
      const val = normalizedRow[key];
      if (val !== undefined && val !== null && String(val).trim() !== '') {
        return val;
      }
    }
  }
  return '';
}

function formatCellBirthDate(val: unknown): string {
  if (val === undefined || val === null || val === '') return '';
  if (typeof val === 'number' && Number.isFinite(val)) {
    const parsed = XLSX.SSF.parse_date_code(val);
    if (parsed && parsed.y && parsed.m && parsed.d) {
      const mm = String(parsed.m).padStart(2, '0');
      const dd = String(parsed.d).padStart(2, '0');
      return `${parsed.y}-${mm}-${dd}`.slice(0, 20);
    }
  }
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    return val.toISOString().slice(0, 10);
  }
  const str = String(val).trim();
  if (!str) return '';
  // Convert dd/mm/yyyy or yyyy/mm/dd cleanly
  const dmy = str.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})$/);
  if (dmy) {
    const dd = dmy[1].padStart(2, '0');
    const mm = dmy[2].padStart(2, '0');
    return `${dmy[3]}-${mm}-${dd}`;
  }
  const ymd = str.match(/^(\d{4})[/\-.](\d{1,2})[/\-.](\d{1,2})$/);
  if (ymd) {
    const mm = ymd[2].padStart(2, '0');
    const dd = ymd[3].padStart(2, '0');
    return `${ymd[1]}-${mm}-${dd}`;
  }
  return str.slice(0, 20);
}

export function downloadStudentsImportTemplate(grades: string[]): void {
  const sampleGrade = grades[0] || 'ثالثه ابتدائي';
  const rows = [
    {
      الاسم: 'مينا جورج سامي (مثال - يمكنك حذفه)',
      المرحلة: sampleGrade,
      النوع: 'ذكر',
      'تاريخ الميلاد': '2015-05-14',
      'هاتف ولي الأمر': '01200000000',
      العنوان: 'شارع النيل - مثال',
      'اسم المستخدم': 'mina_sample',
      'كلمة المرور': '',
    },
  ];
  const ws = XLSX.utils.json_to_sheet(rows);
  ws['!cols'] = [
    { wch: 30 },
    { wch: 18 },
    { wch: 10 },
    { wch: 16 },
    { wch: 18 },
    { wch: 24 },
    { wch: 18 },
    { wch: 16 },
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'نموذج المخدومين');
  XLSX.writeFile(wb, 'نموذج_استيراد_المخدومين.xlsx');
}

export async function parseStudentsSpreadsheet(file: File): Promise<ImportedStudentRow[]> {
  const buffer = await file.arrayBuffer();
  const wb = XLSX.read(buffer, { type: 'array' });
  const sheetName = wb.SheetNames[0];
  if (!sheetName) return [];
  const sheet = wb.Sheets[sheetName];
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' });

  return rawRows
    .map((row) => {
      const normalizedRow: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(row)) {
        normalizedRow[normalizeHeaderKey(k)] = v;
      }

      const fullName = String(
        readCell(normalizedRow, [
          'الاسم',
          'الاسم الكامل',
          'اسم المخدوم',
          'اسم الطالب',
          'اسم الطفل',
          'fullName',
          'full name',
          'name',
          'student name',
          'studentname',
        ])
      )
        .trim()
        .slice(0, 160);

      const grade = String(
        readCell(normalizedRow, ['المرحلة', 'الصف', 'الفصل', 'الفرقة', 'grade', 'class', 'stage', 'level'])
      )
        .trim()
        .slice(0, 160);

      const genderRaw = String(readCell(normalizedRow, ['النوع', 'الجنس', 'gender', 'sex'])).trim();
      const lowerGender = genderRaw.toLowerCase();
      const hasExplicitGender = Boolean(genderRaw);
      const gender: 'ذكر' | 'أنثى' =
        genderRaw.includes('أنث') ||
        genderRaw.includes('انث') ||
        genderRaw.includes('بنت') ||
        genderRaw.includes('بنات') ||
        lowerGender === 'f' ||
        lowerGender === 'female' ||
        lowerGender === 'girl'
          ? 'أنثى'
          : 'ذكر';

      const birthDate = formatCellBirthDate(
        readCell(normalizedRow, [
          'تاريخ الميلاد',
          'الميلاد',
          'birthDate',
          'birth date',
          'birthdate',
          'dob',
          'date of birth',
          'birthday',
        ])
      );

      const phone = String(
        readCell(normalizedRow, ['الهاتف', 'موبايل', 'رقم الهاتف', 'التليفون', 'هاتف', 'phone', 'mobile', 'tel', 'telephone'])
      )
        .trim()
        .slice(0, 40);

      const parentPhone = String(
        readCell(normalizedRow, [
          'هاتف ولي الأمر',
          'رقم ولي الأمر',
          'موبايل ولي الأمر',
          'تليفون ولي الأمر',
          'ولي الأمر',
          'parentPhone',
          'parent phone',
          'parent mobile',
          'guardian phone',
        ]) || phone
      )
        .trim()
        .slice(0, 40);

      const address = String(
        readCell(normalizedRow, ['العنوان', 'السكن', 'عنوان السكن', 'address', 'location', 'home address'])
      )
        .trim()
        .slice(0, 240);

      const username = String(
        readCell(normalizedRow, ['اسم المستخدم', 'المستخدم', 'اليوزر', 'username', 'user name', 'user', 'login'])
      )
        .trim()
        .slice(0, 100);

      const tempPassword = String(
        readCell(normalizedRow, [
          'كلمة المرور',
          'كلمة السر',
          'الباسورد',
          'الرقم السري',
          'password',
          'pass',
          'tempPassword',
          'temp password',
        ])
      )
        .trim()
        .slice(0, 100);

      return {
        fullName,
        grade,
        gender,
        hasExplicitGender,
        birthDate,
        phone,
        parentPhone,
        address,
        username,
        tempPassword,
      };
    })
    .filter((r) => r.fullName.length >= 2);
}

export function buildStudentImportPreview(
  rows: ImportedStudentRow[],
  existingStudents: Array<{
    id: string;
    fullName: string;
    grade: string;
    gender: 'ذكر' | 'أنثى';
    birthDate: string;
    phone: string;
    parentPhone: string;
    address: string;
    username: string;
  }>,
  targetGrade: string,
  defaultGrade: string
): ImportPreviewItem[] {
  const byUsername = new Map<string, (typeof existingStudents)[number]>();
  const byNameGrade = new Map<string, (typeof existingStudents)[number]>();

  for (const stu of existingStudents) {
    const cleanUser = (stu.username || '').trim();
    if (cleanUser) byUsername.set(cleanUser, stu);
    const key = `${normalizeArabicName(stu.fullName)}::${normalizeArabicName(stu.grade)}`;
    byNameGrade.set(key, stu);
  }

  const seenInFileUsers = new Set<string>();
  const seenInFileNameGrade = new Set<string>();
  const fallbackGrade = defaultGrade.trim() || 'المرحلة الأولى';

  return rows.map((row, idx) => {
    const cleanName = row.fullName.trim().slice(0, 160);
    const explicitGrade = row.grade.trim().slice(0, 160);
    const resolvedGrade =
      targetGrade !== 'auto' && targetGrade.trim()
        ? explicitGrade || targetGrade.trim()
        : explicitGrade || fallbackGrade;

    const cleanUser = row.username.trim();
    const nameGradeKey = `${normalizeArabicName(cleanName)}::${normalizeArabicName(resolvedGrade)}`;

    // Match against existing workspace students: exact case-sensitive username first, else normalized name + grade
    const existing =
      (cleanUser ? byUsername.get(cleanUser) : undefined) ||
      byNameGrade.get(nameGradeKey) ||
      // Also match if row didn't specify a grade and student exists with the selected target grade
      undefined;

    // Raw phone/parentPhone/address/birthDate from file (before applying defaults)
    const rawPhone = row.phone.trim();
    const rawParentPhone = row.parentPhone.trim() || rawPhone;
    const rawAddress = row.address.trim();
    const rawBirthDate = row.birthDate.trim();

    if (existing) {
      const patch: NonNullable<ImportPreviewItem['updatePatch']> = {};
      const updatedFields: string[] = [];

      if (isPlaceholderPhone(existing.parentPhone) && !isPlaceholderPhone(rawParentPhone)) {
        patch.parentPhone = rawParentPhone.slice(0, 40);
        updatedFields.push('هاتف ولي الأمر');
      }
      if (isPlaceholderPhone(existing.phone) && !isPlaceholderPhone(rawPhone)) {
        patch.phone = rawPhone.slice(0, 40);
        if (!updatedFields.includes('الهاتف')) updatedFields.push('الهاتف');
      }
      if (isPlaceholderAddress(existing.address) && !isPlaceholderAddress(rawAddress)) {
        patch.address = rawAddress.slice(0, 240);
        updatedFields.push('العنوان');
      }
      if (!(existing.birthDate || '').trim() && rawBirthDate) {
        patch.birthDate = rawBirthDate.slice(0, 20);
        updatedFields.push('تاريخ الميلاد');
      }
      if (!(existing.grade || '').trim() && resolvedGrade) {
        patch.grade = resolvedGrade.slice(0, 160);
        updatedFields.push('المرحلة');
      }

      if (updatedFields.length > 0) {
        return {
          rowIndex: idx,
          status: 'update',
          fullName: existing.fullName,
          grade: existing.grade || resolvedGrade,
          gender: existing.gender,
          birthDate: patch.birthDate ?? existing.birthDate,
          phone: patch.phone ?? existing.phone,
          parentPhone: patch.parentPhone ?? existing.parentPhone,
          address: patch.address ?? existing.address,
          username: existing.username,
          tempPassword: '',
          existingStudentId: existing.id,
          defaultedFields: [],
          updatedFields,
          updatePatch: patch,
        };
      }

      return {
        rowIndex: idx,
        status: 'skip',
        fullName: existing.fullName,
        grade: existing.grade || resolvedGrade,
        gender: existing.gender,
        birthDate: existing.birthDate || '',
        phone: existing.phone || '',
        parentPhone: existing.parentPhone || '',
        address: existing.address || '',
        username: existing.username,
        tempPassword: '',
        existingStudentId: existing.id,
        defaultedFields: [],
        updatedFields: [],
        skipReason: 'موجود مسبقاً ببيانات مكتملة',
      };
    }

    // Check duplicate inside the uploaded file itself
    if (
      (cleanUser && seenInFileUsers.has(cleanUser)) ||
      seenInFileNameGrade.has(nameGradeKey)
    ) {
      return {
        rowIndex: idx,
        status: 'skip',
        fullName: cleanName,
        grade: resolvedGrade,
        gender: row.gender,
        birthDate: rawBirthDate,
        phone: rawPhone,
        parentPhone: rawParentPhone,
        address: rawAddress,
        username: cleanUser,
        tempPassword: '',
        defaultedFields: [],
        updatedFields: [],
        skipReason: 'مكرر داخل نفس الملف',
      };
    }

    if (cleanUser) seenInFileUsers.add(cleanUser);
    seenInFileNameGrade.add(nameGradeKey);

    const defaultedFields: string[] = [];
    if (!explicitGrade) defaultedFields.push('المرحلة');
    if (!row.hasExplicitGender) defaultedFields.push('النوع');
    const finalParentPhone = isPlaceholderPhone(rawParentPhone)
      ? DEFAULT_PLACEHOLDER_PHONE
      : rawParentPhone;
    if (isPlaceholderPhone(rawParentPhone)) defaultedFields.push('هاتف ولي الأمر');
    const finalAddress = isPlaceholderAddress(rawAddress)
      ? DEFAULT_PLACEHOLDER_ADDRESS
      : rawAddress;
    if (isPlaceholderAddress(rawAddress)) defaultedFields.push('العنوان');
    if (!cleanUser) defaultedFields.push('اسم المستخدم');
    if (!row.tempPassword.trim()) defaultedFields.push('كلمة المرور');

    return {
      rowIndex: idx,
      status: 'new',
      fullName: cleanName,
      grade: resolvedGrade,
      gender: row.gender,
      birthDate: rawBirthDate,
      phone: rawPhone,
      parentPhone: finalParentPhone,
      address: finalAddress,
      username: cleanUser,
      tempPassword: row.tempPassword.trim(),
      defaultedFields,
      updatedFields: [],
    };
  });
}
