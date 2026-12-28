import React, { useMemo, useState } from 'react';
import {
  Award,
  Cake,
  CalendarCheck,
  Check,
  FileSpreadsheet,
  Megaphone,
  MessageCircle,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ActionPreset,
  AnnouncementTarget,
  SessionUser,
  Student,
  WorkspaceBundle,
} from '../../types';
import {
  buildWhatsAppUrl,
  exportAttendanceToExcel,
  formatArabicDate,
  getLocalIsoDate,
  getWorkspaceStageNames,
  resolveLogoUrl,
} from '../../utils/api';
import {
  createAnnouncementInFirestore,
  deleteAnnouncementInFirestore,
  recordBulkAttendanceInFirestore,
  recordBulkPointsInFirestore,
  sanitizeId,
  updateWorkspaceActionPresetsInFirestore,
} from '../../services/firestoreService';

interface ServantDashboardProps {
  bundle: WorkspaceBundle;
  currentUser: SessionUser;
  onRefresh: () => Promise<void>;
}

const ARABIC_MONTHS = [
  'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
  'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر',
];

export const ServantDashboard: React.FC<ServantDashboardProps> = ({
  bundle,
  currentUser,
  onRefresh,
}) => {
  const { workspace, students, announcements } = bundle;
  const stageNames = useMemo(() => getWorkspaceStageNames(workspace), [workspace]);
  const isAdmin =
    currentUser.role === 'environment_owner' ||
    currentUser.role === 'head_servant' ||
    currentUser.role === 'assistant_head';

  // Modals
  const [showBirthdayModal, setShowBirthdayModal] = useState(false);
  const [birthdayTab, setBirthdayTab] = useState<'today' | 'month' | 'all'>('today');
  const [showAttendanceModal, setShowAttendanceModal] = useState(false);
  const [showPointsModal, setShowPointsModal] = useState(false);
  const [showExportModal, setShowExportModal] = useState(false);
  const [showAnnouncementModal, setShowAnnouncementModal] = useState(false);

  // Quick Attendance State
  const [attDate, setAttDate] = useState(getLocalIsoDate());
  const [attSession, setAttSession] = useState<'sunday_school' | 'mass'>('sunday_school');
  const [attGrade, setAttGrade] = useState('all');
  const [attMap, setAttMap] = useState<Record<string, 'present' | 'absent'>>({});

  // Quick Points State
  const [ptsSelectedIds, setPtsSelectedIds] = useState<string[]>([]);
  const [ptsMode, setPtsMode] = useState<'bonus' | 'penalty'>('bonus');
  const [ptsAmount, setPtsAmount] = useState(20);
  const [ptsReason, setPtsReason] = useState('');
  const [saveAsPreset, setSaveAsPreset] = useState(false);
  const [deletingPresetId, setDeletingPresetId] = useState('');

  const actionPresets: ActionPreset[] = useMemo(
    () => (Array.isArray(workspace.actionPresets) ? workspace.actionPresets : []),
    [workspace.actionPresets]
  );

  // Excel Export State
  const [expGrade, setExpGrade] = useState('all');
  const [expSession, setExpSession] = useState<'all' | 'mass' | 'sunday_school'>('all');

  // Announcement Form
  const [annForm, setAnnForm] = useState({
    title: '',
    body: '',
    target: 'all' as AnnouncementTarget,
    isUrgent: false,
  });

  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');

  const todayMd = useMemo(() => {
    const now = new Date();
    return { month: now.getMonth() + 1, day: now.getDate() };
  }, []);

  const parseBirthMonthDay = (birthDate: string): { month: number; day: number } | null => {
    if (!birthDate || !birthDate.includes('-')) return null;
    const parts = birthDate.split('-');
    if (parts.length < 3) return null;
    const month = Number(parts[1]);
    const day = Number(parts[2]);
    if (!month || !day) return null;
    return { month, day };
  };

  const todayBirthdays = useMemo(
    () =>
      students.filter((s) => {
        const md = parseBirthMonthDay(s.birthDate);
        return md && md.month === todayMd.month && md.day === todayMd.day;
      }),
    [students, todayMd]
  );

  const monthBirthdays = useMemo(
    () =>
      students.filter((s) => {
        const md = parseBirthMonthDay(s.birthDate);
        return md && md.month === todayMd.month;
      }),
    [students, todayMd]
  );

  const stageCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const g of stageNames) map.set(g, 0);
    for (const s of students) {
      map.set(s.grade, (map.get(s.grade) || 0) + 1);
    }
    return Array.from(map.entries());
  }, [students, stageNames]);

  const buildAttendanceMap = (
    dateStr: string,
    sessionStr: 'sunday_school' | 'mass'
  ): Record<string, 'present' | 'absent'> => {
    const initial: Record<string, 'present' | 'absent'> = {};
    for (const s of students) {
      const existing = s.attendanceHistory.find(
        (a) => a.date === dateStr && a.sessionType === sessionStr
      );
      initial[s.id] = existing ? existing.status : 'present';
    }
    return initial;
  };

  const previouslyRecordedIds = useMemo(() => {
    const ids = new Set<string>();
    for (const s of students) {
      if (
        s.attendanceHistory.some(
          (a) => a.date === attDate && a.sessionType === attSession
        )
      ) {
        ids.add(s.id);
      }
    }
    return ids;
  }, [students, attDate, attSession]);

  const openAttendanceModal = () => {
    setAttMap(buildAttendanceMap(attDate, attSession));
    setShowAttendanceModal(true);
  };

  const handleSaveAttendance = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      const targetStudents =
        attGrade === 'all' ? students : students.filter((s) => s.grade === attGrade);
      const records = targetStudents.map((s) => ({
        studentId: s.id,
        status: attMap[s.id] || ('present' as const),
      }));
      await recordBulkAttendanceInFirestore(
        workspace.id,
        attDate,
        attSession,
        records,
        currentUser.fullName,
        students
      );
      setShowAttendanceModal(false);
      setFeedback('تم تسجيل الحضور والغياب وتحديث نسب المواظبة.');
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ كشف الحضور.');
    } finally {
      setSaving(false);
    }
  };

  const handleDeletePreset = async (presetId: string) => {
    setDeletingPresetId(presetId);
    setError('');
    try {
      const next = actionPresets.filter((p) => p.id !== presetId);
      await updateWorkspaceActionPresetsInFirestore(workspace.id, next);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حذف القالب السريع.');
    } finally {
      setDeletingPresetId('');
    }
  };

  const handleSavePoints = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanReason = ptsReason.trim();
    if (ptsSelectedIds.length === 0 || !cleanReason) return;
    setSaving(true);
    setError('');
    try {
      await recordBulkPointsInFirestore(
        workspace.id,
        ptsSelectedIds,
        ptsAmount,
        ptsMode,
        cleanReason,
        currentUser.fullName,
        students
      );

      if (saveAsPreset) {
        const duplicateExists = actionPresets.some(
          (p) =>
            p.type === ptsMode &&
            p.points === ptsAmount &&
            p.reason.trim() === cleanReason
        );
        if (!duplicateExists) {
          const newPreset: ActionPreset = {
            id: sanitizeId('pst'),
            type: ptsMode,
            points: Math.max(1, Number(ptsAmount) || 1),
            reason: cleanReason,
          };
          await updateWorkspaceActionPresetsInFirestore(workspace.id, [
            ...actionPresets,
            newPreset,
          ]);
        }
      }

      setShowPointsModal(false);
      setPtsSelectedIds([]);
      setPtsReason('');
      setSaveAsPreset(false);
      setFeedback('تم تحديث رصيد النقاط للمخدومين المختارين.');
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحديث النقاط.');
    } finally {
      setSaving(false);
    }
  };

  const handleCreateAnnouncement = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      await createAnnouncementInFirestore(workspace.id, annForm, currentUser);
      setShowAnnouncementModal(false);
      setAnnForm({ title: '', body: '', target: 'all', isUrgent: false });
      setFeedback('تم نشر الإعلان بنجاح.');
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر نشر الإعلان.');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteAnnouncement = async (id: string) => {
    setError('');
    try {
      await deleteAnnouncementInFirestore(workspace.id, id);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حذف الإعلان.');
    }
  };

  const attFilteredStudents =
    attGrade === 'all' ? students : students.filter((s) => s.grade === attGrade);

  const attSummaryCounts = useMemo(() => {
    let present = 0;
    let absent = 0;
    for (const s of attFilteredStudents) {
      if (attMap[s.id] === 'absent') absent++;
      else present++;
    }
    return { present, absent };
  }, [attFilteredStudents, attMap]);

  const handleBulkAttendanceStatus = (status: 'present' | 'absent') => {
    if (attFilteredStudents.length === 0) return;
    setAttMap((prev) => {
      const next = { ...prev };
      for (const s of attFilteredStudents) {
        next[s.id] = status;
      }
      return next;
    });
  };

  const togglePointStudent = (id: string) => {
    setPtsSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  return (
    <div className="space-y-6">
      {feedback && (
        <div className="px-5 py-3 rounded-2xl bg-[#FBF2D8] border border-[#D4AF37]/40 text-xs font-bold text-[#2C1813] flex items-center justify-between">
          <span>{feedback}</span>
          <button type="button" onClick={() => setFeedback('')} className="cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {error && (
        <div className="px-5 py-3 rounded-2xl bg-[#FDF2F4] border border-[#7A1523]/25 text-xs font-bold text-[#7A1523] flex items-center justify-between">
          <span>{error}</span>
          <button type="button" onClick={() => setError('')} className="cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Workspace Branded Hero */}
      <section className="bg-[#FFFDF9] border border-[#EAE0D5] rounded-3xl p-6 sm:p-8 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
        <div className="flex items-start gap-4">
          <img
            src={resolveLogoUrl(workspace.logoUrl)}
            alt={workspace.className}
            referrerPolicy="no-referrer"
            className="w-16 h-16 rounded-2xl object-cover border border-[#EAE0D5] bg-[#FAF6EE] shrink-0"
          />
          <div>
            <p className="text-xs font-bold text-[#A46714]">{workspace.churchName}</p>
            <h1 className="text-2xl sm:text-3xl font-black text-[#2C1813] mt-0.5">
              {workspace.className}
            </h1>
            <p className="text-xs text-[#755953] mt-2 max-w-2xl leading-relaxed">
              {workspace.verse}
            </p>
          </div>
        </div>

        {/* Quick Actions Toolbar */}
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={openAttendanceModal}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#7A1523] hover:bg-[#620F1B] text-white text-xs font-bold cursor-pointer"
          >
            <CalendarCheck className="w-4 h-4" />
            تسجيل حضور سريع
          </button>
          <button
            type="button"
            onClick={() => {
              setSaveAsPreset(false);
              setShowPointsModal(true);
            }}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#FBF2D8] hover:bg-[#D4AF37]/25 border border-[#D4AF37]/40 text-[#2C1813] text-xs font-bold cursor-pointer"
          >
            <Award className="w-4 h-4 text-[#A46714]" />
            نقاط سريعة
          </button>
          <button
            type="button"
            onClick={() => setShowExportModal(true)}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#FAF6EE] hover:bg-[#EAE0D5]/50 border border-[#EAE0D5] text-[#2C1813] text-xs font-bold cursor-pointer"
          >
            <FileSpreadsheet className="w-4 h-4 text-emerald-700" />
            تصدير Excel
          </button>
        </div>
      </section>

      {/* Today's Birthdays Banner */}
      <section className="bg-[#FBF2D8]/70 border border-[#D4AF37]/40 rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-[#FFFDF9] border border-[#D4AF37]/40 text-[#A46714] flex items-center justify-center shrink-0">
            <Cake className="w-5 h-5" />
          </div>
          <div>
            <h2 className="font-extrabold text-sm text-[#2C1813]">
              مركز أعياد الميلاد ({todayBirthdays.length} اليوم · {monthBirthdays.length} هذا الشهر)
            </h2>
            <p className="text-xs text-[#755953] mt-0.5">
              {todayBirthdays.length > 0
                ? `يحتفل اليوم: ${todayBirthdays.map((b) => b.fullName).join('، ')}`
                : 'لا توجد أعياد ميلاد مسجلة بتاريخ اليوم.'}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setShowBirthdayModal(true)}
          className="px-4 py-2 rounded-xl bg-[#FFFDF9] border border-[#D4AF37]/50 hover:border-[#A46714] text-xs font-bold text-[#A46714] whitespace-nowrap cursor-pointer"
        >
          عرض تقويم الـ 12 شهراً والتهنئة
        </button>
      </section>

      {/* Stage Headcount Breakdown */}
      <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
        <div className="bg-[#FFFDF9] border border-[#EAE0D5] rounded-2xl p-5">
          <p className="text-xs font-semibold text-[#755953]">إجمالي المخدومين</p>
          <p className="text-3xl font-black font-mono tabular-nums text-[#7A1523] mt-1">
            {students.length}
          </p>
        </div>
        <div className="bg-[#FFFDF9] border border-[#EAE0D5] rounded-2xl p-5">
          <p className="text-xs font-semibold text-[#755953]">إجمالي الخدام</p>
          <p className="text-3xl font-black font-mono tabular-nums text-[#A46714] mt-1">
            {bundle.servants.length}
          </p>
        </div>
        {stageCounts.map(([stage, count]) => (
          <div key={stage} className="bg-[#FFFDF9] border border-[#EAE0D5] rounded-2xl p-5">
            <p className="text-xs font-semibold text-[#755953] truncate">{stage}</p>
            <p className="text-3xl font-black font-mono tabular-nums text-[#2C1813] mt-1">
              {count}
            </p>
          </div>
        ))}
      </section>

      {/* Announcements Wall */}
      <section className="bg-[#FFFDF9] border border-[#EAE0D5] rounded-2xl p-6 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Megaphone className="w-5 h-5 text-[#7A1523]" />
            <h2 className="font-extrabold text-base text-[#2C1813]">حائط الإعلانات والتنبيهات</h2>
          </div>
          <button
            type="button"
            onClick={() => setShowAnnouncementModal(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#7A1523] hover:bg-[#620F1B] text-white text-xs font-bold cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            إعلان جديد
          </button>
        </div>

        {announcements.length === 0 ? (
          <p className="text-sm text-[#755953] py-6 text-center">لا توجد إعلانات منشورة في هذا الفصل.</p>
        ) : (
          <div className="divide-y divide-[#EAE0D5]">
            {announcements.map((ann) => (
              <article key={ann.id} className="py-4 first:pt-0 last:pb-0 flex items-start justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    {ann.isUrgent && <span className="font-extrabold text-[#7A1523]">[عاجل]</span>}
                    <h3 className="font-extrabold text-sm text-[#2C1813]">{ann.title}</h3>
                    <span className="text-[#755953]">
                      · {ann.target === 'all' ? 'للجميع' : ann.target === 'students_only' ? 'للمخدومين فقط' : 'للخدام فقط'}
                    </span>
                  </div>
                  <p className="text-xs text-[#755953] leading-relaxed">{ann.body}</p>
                  <p className="text-[11px] text-[#755953] font-mono tabular-nums">
                    {ann.authorName} ({ann.authorRole}) · {formatArabicDate(ann.createdAt)}
                  </p>
                </div>
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => handleDeleteAnnouncement(ann.id)}
                    className="p-2 rounded-xl hover:bg-[#FDF2F4] text-[#7A1523] shrink-0 cursor-pointer"
                    title="حذف الإعلان"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </article>
            ))}
          </div>
        )}
      </section>

      {/* Birthday 3-Tab Modal */}
      {showBirthdayModal && (
        <div className="fixed inset-0 w-full h-full z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4">
          <div className="bg-[#FFFDF9] border border-[#EAE0D5] rounded-3xl w-full max-w-[calc(100vw-24px)] sm:max-w-2xl mx-auto max-h-[88vh] overflow-y-auto overflow-x-hidden p-4 sm:p-6 space-y-5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base sm:text-lg font-extrabold text-[#2C1813]">مركز أعياد الميلاد</h3>
              <button
                type="button"
                onClick={() => setShowBirthdayModal(false)}
                className="p-2 rounded-xl hover:bg-[#FAF6EE] cursor-pointer shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex items-center gap-1 p-1 bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl w-fit max-w-full overflow-x-auto no-scrollbar">
              {[
                { key: 'today', label: `اليوم (${todayBirthdays.length})` },
                { key: 'month', label: `هذا الشهر (${monthBirthdays.length})` },
                { key: 'all', label: 'الـ 12 شهراً' },
              ].map((t) => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setBirthdayTab(t.key as 'today' | 'month' | 'all')}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer ${
                    birthdayTab === t.key ? 'bg-[#7A1523] text-white' : 'text-[#755953]'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {birthdayTab !== 'all' ? (
              <div className="divide-y divide-[#EAE0D5]">
                {(birthdayTab === 'today' ? todayBirthdays : monthBirthdays).length === 0 ? (
                  <p className="py-8 text-center text-sm text-[#755953]">لا توجد أعياد ميلاد في هذه القائمة.</p>
                ) : (
                  (birthdayTab === 'today' ? todayBirthdays : monthBirthdays).map((s) => (
                    <div key={s.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="font-bold text-sm text-[#2C1813] break-words">{s.fullName}</p>
                        <p className="text-xs text-[#755953] font-mono tabular-nums">
                          {s.grade} · {s.birthDate}
                        </p>
                      </div>
                      {(s.parentPhone || s.phone) && (
                        <a
                          href={buildWhatsAppUrl(
                            s.parentPhone || s.phone,
                            `كل سنة وأنت طيب يا ${s.fullName}! أسرة ${workspace.className} تهنئك بعيد ميلادك السعيد.`
                          )}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-bold shrink-0"
                        >
                          <MessageCircle className="w-3.5 h-3.5" />
                          تهنئة واتساب
                        </a>
                      )}
                    </div>
                  ))
                )}
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {ARABIC_MONTHS.map((mName, idx) => {
                  const list = students.filter((s) => parseBirthMonthDay(s.birthDate)?.month === idx + 1);
                  return (
                    <div key={mName} className="p-3.5 rounded-2xl bg-[#FAF6EE] border border-[#EAE0D5]">
                      <div className="flex items-center justify-between mb-1.5">
                        <span className="font-bold text-xs text-[#7A1523]">{mName}</span>
                        <span className="text-xs font-mono tabular-nums text-[#755953]">{list.length}</span>
                      </div>
                      {list.length === 0 ? (
                        <p className="text-[11px] text-[#755953]">—</p>
                      ) : (
                        <ul className="text-xs space-y-1">
                          {list.map((s) => (
                            <li key={s.id} className="flex items-center justify-between gap-2">
                              <span className="min-w-0 break-words">{s.fullName}</span>
                              <span className="font-mono text-[11px] text-[#755953] shrink-0">{s.birthDate.slice(5)}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Quick Attendance Modal */}
      {showAttendanceModal && (
        <div className="fixed inset-0 w-full h-full z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4">
          <div className="bg-[#FFFDF9] border border-[#EAE0D5] rounded-3xl w-full max-w-[calc(100vw-24px)] sm:max-w-2xl mx-auto max-h-[90vh] overflow-y-auto overflow-x-hidden p-4 sm:p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base sm:text-lg font-extrabold text-[#2C1813]">
                تسجيل الحضور والغياب السريع
              </h3>
              <button
                type="button"
                onClick={() => setShowAttendanceModal(false)}
                className="p-1.5 rounded-xl hover:bg-[#FAF6EE] cursor-pointer shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveAttendance} className="space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 sm:gap-3">
                <input
                  type="date"
                  value={attDate}
                  onChange={(e) => {
                    const nextDate = e.target.value;
                    setAttDate(nextDate);
                    setAttMap(buildAttendanceMap(nextDate, attSession));
                  }}
                  className="w-full min-w-0 bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl px-3 py-2 text-sm font-mono"
                />
                <select
                  value={attSession}
                  onChange={(e) => {
                    const nextSess = e.target.value as 'sunday_school' | 'mass';
                    setAttSession(nextSess);
                    setAttMap(buildAttendanceMap(attDate, nextSess));
                  }}
                  className="w-full min-w-0 bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl px-3 py-2 text-sm"
                >
                  <option value="sunday_school">مدارس الأحد</option>
                  <option value="mass">القداس الإلهي</option>
                </select>
                <select
                  value={attGrade}
                  onChange={(e) => setAttGrade(e.target.value)}
                  className="w-full min-w-0 bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl px-3 py-2 text-sm"
                >
                  <option value="all">كل المراحل</option>
                  {stageNames.map((g) => (
                    <option key={g} value={g}>{g}</option>
                  ))}
                </select>
              </div>

              {/* Compact Summary & Bulk Action Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#FAF6EE] border border-[#EAE0D5] text-xs">
                <div className="flex items-center gap-3 font-bold tabular-nums">
                  <span className="text-emerald-700 whitespace-nowrap">
                    حاضر: {attSummaryCounts.present}
                  </span>
                  <span className="text-[#EAE0D5]">|</span>
                  <span className="text-rose-700 whitespace-nowrap">
                    غائب: {attSummaryCounts.absent}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={attFilteredStudents.length === 0}
                    onClick={() => handleBulkAttendanceStatus('present')}
                    className="inline-flex items-center gap-1 bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 rounded-xl px-3 py-1.5 text-xs font-bold whitespace-nowrap cursor-pointer transition-colors disabled:opacity-50"
                  >
                    <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                    الكل حاضر
                  </button>
                  <button
                    type="button"
                    disabled={attFilteredStudents.length === 0}
                    onClick={() => handleBulkAttendanceStatus('absent')}
                    className="inline-flex items-center gap-1 bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100 rounded-xl px-3 py-1.5 text-xs font-bold whitespace-nowrap cursor-pointer transition-colors disabled:opacity-50"
                  >
                    <X className="w-3.5 h-3.5 stroke-[2.5]" />
                    الكل غائب
                  </button>
                </div>
              </div>

              <div className="divide-y divide-[#EAE0D5] max-h-80 overflow-y-auto border border-[#EAE0D5] rounded-2xl px-3 sm:px-4">
                {attFilteredStudents.length === 0 ? (
                  <p className="py-8 text-center text-xs text-[#755953]">
                    لا يوجد مخدومون في هذه المرحلة.
                  </p>
                ) : (
                  attFilteredStudents.map((s: Student) => {
                    const isAbsent = attMap[s.id] === 'absent';
                    const isPreviouslyRecorded = previouslyRecordedIds.has(s.id);
                    return (
                      <div key={s.id} className="py-2.5 flex items-center justify-between gap-2.5 sm:gap-3">
                        <div className="flex-1 min-w-0">
                          <p className="font-bold text-sm text-[#2C1813] leading-snug break-words">
                            {s.fullName}
                          </p>
                          <p className="text-[11px] text-[#755953] mt-0.5 flex flex-wrap items-center gap-x-2">
                            <span>{s.grade}</span>
                            {isPreviouslyRecorded && (
                              <span className="text-emerald-700 font-bold">· مسجل مسبقا</span>
                            )}
                          </p>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => setAttMap((p) => ({ ...p, [s.id]: 'present' }))}
                            aria-label={`حاضر - ${s.fullName}`}
                            title="حاضر"
                            className={`w-[38px] h-[38px] sm:w-10 sm:h-10 rounded-xl border flex items-center justify-center cursor-pointer transition-colors ${
                              !isAbsent
                                ? 'bg-emerald-600 border-emerald-600 text-white shadow-xs'
                                : 'bg-[#FAF6EE] border-[#EAE0D5] text-emerald-700 hover:bg-emerald-50'
                            }`}
                          >
                            <Check className="w-4 h-4 stroke-[2.5]" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setAttMap((p) => ({ ...p, [s.id]: 'absent' }))}
                            aria-label={`غائب - ${s.fullName}`}
                            title="غائب"
                            className={`w-[38px] h-[38px] sm:w-10 sm:h-10 rounded-xl border flex items-center justify-center cursor-pointer transition-colors ${
                              isAbsent
                                ? 'bg-rose-600 border-rose-600 text-white shadow-xs'
                                : 'bg-[#FAF6EE] border-rose-200 text-rose-600 hover:bg-rose-50'
                            }`}
                          >
                            <X className="w-4 h-4 stroke-[2.5]" />
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowAttendanceModal(false)}
                  className="px-4 py-2 rounded-xl border border-[#EAE0D5] text-xs font-bold cursor-pointer"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={saving || attFilteredStudents.length === 0}
                  className="px-5 py-2 rounded-xl bg-[#7A1523] text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                >
                  {saving ? 'جاري الحفظ...' : 'حفظ كشف الحضور'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Quick Points Modal */}
      {showPointsModal && (
        <div className="fixed inset-0 w-full h-full z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4">
          <div className="bg-[#FFFDF9] border border-[#EAE0D5] rounded-3xl w-full max-w-[calc(100vw-24px)] sm:max-w-xl mx-auto max-h-[90vh] overflow-y-auto overflow-x-hidden p-4 sm:p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base sm:text-lg font-extrabold text-[#2C1813]">تعديل النقاط السريع</h3>
              <button
                type="button"
                onClick={() => setShowPointsModal(false)}
                className="p-1.5 rounded-xl hover:bg-[#FAF6EE] cursor-pointer shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSavePoints} className="space-y-3.5">
              {/* Saved Quick Action Presets (Strictly Empty Until User Saves) */}
              {actionPresets.length === 0 ? (
                <p className="text-[11px] text-[#755953] leading-relaxed">
                  لا توجد قوالب محفوظة بعد — حدد خيار الحفظ بالأسفل لإضافة قالبك السريع الأول.
                </p>
              ) : (
                <div className="space-y-1.5">
                  <span className="block text-[11px] font-bold text-[#755953]">
                    قوالبك السريعة المحفوظة (اضغط للتعبئة التلقائية):
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    {actionPresets.map((preset) => {
                      const isPenalty = preset.type === 'penalty';
                      return (
                        <div
                          key={preset.id}
                          className={`inline-flex items-center gap-1 rounded-full border pl-1.5 pr-3 py-1 text-xs font-bold max-w-full ${
                            isPenalty
                              ? 'bg-[#FDF2F4] border-[#7A1523]/25 text-[#7A1523]'
                              : 'bg-emerald-50 border-emerald-200 text-emerald-800'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setPtsMode(preset.type);
                              setPtsAmount(preset.points);
                              setPtsReason(preset.reason);
                            }}
                            className="inline-flex items-center gap-1.5 cursor-pointer text-right min-w-0"
                          >
                            <span className="font-mono tabular-nums shrink-0">
                              {isPenalty ? `-${preset.points}` : `+${preset.points}`}
                            </span>
                            <span className="truncate max-w-[180px] sm:max-w-[220px]">
                              {preset.reason}
                            </span>
                          </button>
                          <button
                            type="button"
                            disabled={deletingPresetId === preset.id}
                            onClick={() => void handleDeletePreset(preset.id)}
                            aria-label={`حذف القالب ${preset.reason}`}
                            title="حذف القالب"
                            className="p-0.5 rounded-full hover:bg-black/10 cursor-pointer shrink-0"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <select
                  value={ptsMode}
                  onChange={(e) => setPtsMode(e.target.value as 'bonus' | 'penalty')}
                  className="w-full min-w-0 bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl px-3 py-2 text-sm font-bold"
                >
                  <option value="bonus">إضافة مكافأة (+)</option>
                  <option value="penalty">خصم نقاط (-)</option>
                </select>
                <input
                  type="number"
                  min={1}
                  max={1000}
                  required
                  value={ptsAmount}
                  onChange={(e) => setPtsAmount(Number(e.target.value))}
                  className="w-full min-w-0 bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl px-3 py-2 text-sm font-mono"
                />
              </div>

              <div className="space-y-2">
                <input
                  type="text"
                  required
                  maxLength={300}
                  value={ptsReason}
                  onChange={(e) => setPtsReason(e.target.value)}
                  placeholder="سبب التعديل (إلزامي، مثال: حفظ مزمور الأسبوع)"
                  className="w-full bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl px-3.5 py-2.5 text-sm"
                />
                <label className="flex items-center gap-2 text-xs font-bold text-[#755953] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={saveAsPreset}
                    onChange={(e) => setSaveAsPreset(e.target.checked)}
                    className="rounded accent-[#7A1523]"
                  />
                  <span>حفظ هذا السبب والدرجة كقالب سريع للمرات القادمة</span>
                </label>
              </div>

              <div className="max-h-60 overflow-y-auto border border-[#EAE0D5] rounded-2xl divide-y divide-[#EAE0D5] px-3">
                {students.map((s) => (
                  <label key={s.id} className="py-2 flex items-center justify-between gap-2 text-xs cursor-pointer">
                    <div className="flex items-center gap-2 min-w-0 flex-1">
                      <input
                        type="checkbox"
                        checked={ptsSelectedIds.includes(s.id)}
                        onChange={() => togglePointStudent(s.id)}
                        className="shrink-0 accent-[#7A1523]"
                      />
                      <span className="font-bold break-words">{s.fullName}</span>
                    </div>
                    <span className="font-mono tabular-nums text-[#755953] shrink-0">{s.points} نقطة</span>
                  </label>
                ))}
              </div>

              <button
                type="submit"
                disabled={saving || ptsSelectedIds.length === 0}
                className="w-full py-2.5 rounded-xl bg-[#7A1523] text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {saving ? 'جاري التنفيذ...' : `تطبيق على (${ptsSelectedIds.length}) مخدوم`}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Excel Export Modal */}
      {showExportModal && (
        <div className="fixed inset-0 w-full h-full z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4">
          <div className="bg-[#FFFDF9] border border-[#EAE0D5] rounded-3xl w-full max-w-[calc(100vw-24px)] sm:max-w-md mx-auto overflow-x-hidden p-4 sm:p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base sm:text-lg font-extrabold text-[#2C1813]">تصدير تقرير الحضور (Excel)</h3>
              <button
                type="button"
                onClick={() => setShowExportModal(false)}
                className="p-1.5 rounded-xl hover:bg-[#FAF6EE] cursor-pointer shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-3">
              <select
                value={expGrade}
                onChange={(e) => setExpGrade(e.target.value)}
                className="w-full bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl px-3.5 py-2.5 text-sm"
              >
                <option value="all">جميع المراحل</option>
                {stageNames.map((g) => (
                  <option key={g} value={g}>{g}</option>
                ))}
              </select>
              <select
                value={expSession}
                onChange={(e) => setExpSession(e.target.value as 'all' | 'mass' | 'sunday_school')}
                className="w-full bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl px-3.5 py-2.5 text-sm"
              >
                <option value="all">جميع اللقاءات (قداس + مدارس أحد)</option>
                <option value="sunday_school">مدارس الأحد فقط</option>
                <option value="mass">القداس الإلهي فقط</option>
              </select>
              <button
                type="button"
                onClick={() => {
                  exportAttendanceToExcel(students, workspace.className, expGrade, expSession);
                  setShowExportModal(false);
                }}
                className="w-full py-2.5 rounded-xl bg-[#7A1523] text-white text-xs font-bold cursor-pointer"
              >
                تحميل ملف .xlsx الآن
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Create Announcement Modal */}
      {showAnnouncementModal && (
        <div className="fixed inset-0 w-full h-full z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4">
          <div className="bg-[#FFFDF9] border border-[#EAE0D5] rounded-3xl w-full max-w-[calc(100vw-24px)] sm:max-w-lg mx-auto overflow-x-hidden p-4 sm:p-6 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base sm:text-lg font-extrabold text-[#2C1813]">نشر إعلان جديد للفصل</h3>
              <button
                type="button"
                onClick={() => setShowAnnouncementModal(false)}
                className="p-1.5 rounded-xl hover:bg-[#FAF6EE] cursor-pointer shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateAnnouncement} className="space-y-4">
              <input
                type="text"
                required
                maxLength={160}
                value={annForm.title}
                onChange={(e) => setAnnForm({ ...annForm, title: e.target.value })}
                placeholder="عنوان الإعلان"
                className="w-full bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl px-3.5 py-2.5 text-sm"
              />
              <textarea
                rows={3}
                required
                maxLength={2000}
                value={annForm.body}
                onChange={(e) => setAnnForm({ ...annForm, body: e.target.value })}
                placeholder="تفاصيل الإعلان..."
                className="w-full bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl px-3.5 py-2.5 text-sm"
              />
              <div className="flex flex-wrap items-center justify-between gap-3">
                <select
                  value={annForm.target}
                  onChange={(e) => setAnnForm({ ...annForm, target: e.target.value as AnnouncementTarget })}
                  className="bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl px-3.5 py-2 text-xs font-bold"
                >
                  <option value="all">للجميع (الخدام والمخدومين)</option>
                  <option value="students_only">للمخدومين وأولياء الأمور</option>
                  <option value="servants_only">للخدام فقط</option>
                </select>
                <label className="flex items-center gap-2 text-xs font-bold text-[#7A1523] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={annForm.isUrgent}
                    onChange={(e) => setAnnForm({ ...annForm, isUrgent: e.target.checked })}
                  />
                  إعلان عاجل
                </label>
              </div>
              <button
                type="submit"
                disabled={saving}
                className="w-full py-2.5 rounded-xl bg-[#7A1523] text-white text-xs font-bold cursor-pointer"
              >
                {saving ? 'جاري النشر...' : 'نشر الإعلان'}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
