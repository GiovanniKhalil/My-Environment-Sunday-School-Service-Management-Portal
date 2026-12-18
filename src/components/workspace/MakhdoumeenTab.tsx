import React, { useEffect, useMemo, useState } from 'react';
import {
  FileUp,
  Layers,
  MessageCircle,
  Phone,
  Plus,
  Search,
  Trash2,
  Upload,
  User,
  X,
} from 'lucide-react';
import type {
  Gender,
  SessionUser,
  Student,
  WorkspaceBundle,
} from '../../types';
import {
  buildWhatsAppUrl,
  compressImageToDataUrl,
  getWorkspaceStageNames,
  parseStudentsSpreadsheet,
  type ImportedStudentRow,
} from '../../utils/api';
import {
  addStudentInFirestore,
  deleteStudentInFirestore,
  importStudentsInFirestore,
  runBatchStudentsActionInFirestore,
  updateStudentInFirestore,
} from '../../services/firestoreService';
import { PasswordInput } from '../PasswordInput';

interface MakhdoumeenTabProps {
  bundle: WorkspaceBundle;
  currentUser: SessionUser;
  onRefresh: () => Promise<void>;
}

export const MakhdoumeenTab: React.FC<MakhdoumeenTabProps> = ({
  bundle,
  currentUser,
  onRefresh,
}) => {
  const { workspace, students, visitationSchedules } = bundle;
  const stageNames = useMemo(() => getWorkspaceStageNames(workspace), [workspace]);
  const isAdmin =
    currentUser.role === 'environment_owner' ||
    currentUser.role === 'head_servant' ||
    currentUser.role === 'assistant_head';

  const [search, setSearch] = useState('');
  const [gradeFilter, setGradeFilter] = useState('all');
  const [genderFilter, setGenderFilter] = useState<'all' | Gender>('all');

  const [selectedStudent, setSelectedStudent] = useState<Student | null>(null);
  const [originalStudentUsername, setOriginalStudentUsername] = useState('');
  const [showAddModal, setShowAddModal] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [showBatchModal, setShowBatchModal] = useState(false);

  const [addForm, setAddForm] = useState({
    fullName: '',
    grade: stageNames[0] || '',
    gender: 'ذكر' as Gender,
    birthDate: '',
    phone: '',
    parentPhone: '',
    address: '',
    username: '',
    tempPassword: '',
  });

  const [importRows, setImportRows] = useState<ImportedStudentRow[]>([]);
  const [batchAction, setBatchAction] = useState<'promote_grade' | 'delete_grade' | 'reset_points'>('promote_grade');
  const [batchFromGrade, setBatchFromGrade] = useState(stageNames[0] || '');
  const [batchToGrade, setBatchToGrade] = useState(stageNames[1] || stageNames[0] || '');
  const [batchKeyword, setBatchKeyword] = useState('');

  useEffect(() => {
    setAddForm((prev) =>
      stageNames.includes(prev.grade) ? prev : { ...prev, grade: stageNames[0] || '' }
    );
    setBatchFromGrade((prev) => (stageNames.includes(prev) ? prev : stageNames[0] || ''));
    setBatchToGrade((prev) => prev || stageNames[1] || stageNames[0] || '');
    if (gradeFilter !== 'all' && !stageNames.includes(gradeFilter)) {
      setGradeFilter('all');
    }
  }, [stageNames, gradeFilter]);

  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');

  const filteredStudents = useMemo(() => {
    const q = search.trim().toLowerCase();
    return students.filter((s) => {
      if (gradeFilter !== 'all' && s.grade !== gradeFilter) return false;
      if (genderFilter !== 'all' && s.gender !== genderFilter) return false;
      if (q && !s.fullName.toLowerCase().includes(q) && !s.username.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [students, search, gradeFilter, genderFilter]);

  const handleAddStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      await addStudentInFirestore(workspace.id, addForm, workspace);
      setShowAddModal(false);
      setAddForm({
        fullName: '',
        grade: stageNames[0] || '',
        gender: 'ذكر',
        birthDate: '',
        phone: '',
        parentPhone: '',
        address: '',
        username: '',
        tempPassword: '',
      });
      setFeedback('تمت إضافة المخدوم وإنشاء حساب الدخول بنجاح.');
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إضافة المخدوم.');
    } finally {
      setSaving(false);
    }
  };

  const handleFileImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError('');
    try {
      const parsed = await parseStudentsSpreadsheet(file);
      setImportRows(parsed);
    } catch {
      setError('تعذر قراءة ملف Excel / CSV. تأكد من وجود عمود "الاسم".');
    }
  };

  const handleConfirmImport = async () => {
    if (importRows.length === 0) return;
    setSaving(true);
    setError('');
    try {
      const res = await importStudentsInFirestore(
        workspace.id,
        importRows,
        workspace,
        students
      );
      setShowImportModal(false);
      setImportRows([]);
      setFeedback(`تم استيراد ${res.importedCount} مخدوم بنجاح (وتخطي ${res.skippedCount} مكرر/غير صالح).`);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل الاستيراد.');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveStudentDetail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedStudent) return;
    setSaving(true);
    setError('');
    try {
      await updateStudentInFirestore(workspace.id, selectedStudent, originalStudentUsername);
      setSelectedStudent(null);
      setOriginalStudentUsername('');
      setFeedback('تم تحديث بيانات المخدوم ومزامنتها بنجاح.');
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر حفظ التعديلات.');
    } finally {
      setSaving(false);
    }
  };

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !selectedStudent) return;
    const dataUrl = await compressImageToDataUrl(file, 260, 0.78);
    setSelectedStudent({ ...selectedStudent, avatarUrl: dataUrl });
  };

  const handleDeleteStudent = async (studentId: string) => {
    const target = students.find((s) => s.id === studentId);
    if (!target) return;
    await deleteStudentInFirestore(workspace.id, target, students.length, visitationSchedules);
    setSelectedStudent(null);
    setFeedback('تم حذف ملف المخدوم.');
    await onRefresh();
  };

  const handleRunBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      await runBatchStudentsActionInFirestore(
        workspace.id,
        batchAction,
        batchFromGrade,
        batchToGrade,
        batchKeyword.trim(),
        students,
        visitationSchedules
      );
      setShowBatchModal(false);
      setBatchKeyword('');
      setFeedback('تم تنفيذ العملية الجماعية بنجاح.');
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تنفيذ العملية.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      {feedback && (
        <div className="px-4 py-3 rounded-2xl bg-[#FBF2D8] border border-[#D4AF37]/40 text-xs font-bold text-[#2C1813] flex items-center justify-between">
          <span>{feedback}</span>
          <button type="button" onClick={() => setFeedback('')} className="cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {error && (
        <div className="px-4 py-3 rounded-2xl bg-[#FDF2F4] border border-[#7A1523]/25 text-xs font-bold text-[#7A1523] flex items-center justify-between">
          <span>{error}</span>
          <button type="button" onClick={() => setError('')} className="cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Toolbar */}
      <div className="bg-[#FFFDF9] border border-[#EAE0D5] rounded-2xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3 flex-1">
          <div className="relative flex-1 min-w-[180px]">
            <Search className="w-4 h-4 text-[#755953] absolute right-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="ابحث بالاسم أو اسم المستخدم..."
              className="w-full bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl pr-10 pl-4 py-2 text-sm focus:border-[#7A1523] focus:outline-none"
            />
          </div>
          <select
            value={gradeFilter}
            onChange={(e) => setGradeFilter(e.target.value)}
            className="bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl px-3 py-2 text-xs font-bold"
          >
            <option value="all">كل المراحل ({students.length})</option>
            {stageNames.map((g) => (
              <option key={g} value={g}>{g}</option>
            ))}
          </select>
          <select
            value={genderFilter}
            onChange={(e) => setGenderFilter(e.target.value as 'all' | Gender)}
            className="bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl px-3 py-2 text-xs font-bold"
          >
            <option value="all">الكل</option>
            <option value="ذكر">بنين</option>
            <option value="أنثى">بنات</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setShowAddModal(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#7A1523] hover:bg-[#620F1B] text-white text-xs font-bold cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            إضافة مخدوم
          </button>
          <button
            type="button"
            onClick={() => setShowImportModal(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#FAF6EE] hover:bg-[#FBF2D8] border border-[#EAE0D5] text-[#2C1813] text-xs font-bold cursor-pointer"
          >
            <FileUp className="w-4 h-4 text-[#A46714]" />
            استيراد Excel/CSV
          </button>
          {isAdmin && (
            <button
              type="button"
              onClick={() => setShowBatchModal(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#FAF6EE] hover:bg-[#FDF2F4] border border-[#EAE0D5] text-[#7A1523] text-xs font-bold cursor-pointer"
            >
              <Layers className="w-4 h-4" />
              أدوات جماعية
            </button>
          )}
        </div>
      </div>

      {/* Students Responsive Cards Grid */}
      {filteredStudents.length === 0 ? (
        <div className="bg-[#FFFDF9] border border-[#EAE0D5] rounded-2xl p-12 text-center text-sm text-[#755953]">
          لا يوجد مخدومون مطابقون. أضف أول مخدوم أو استورد كشف Excel.
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredStudents.map((s) => {
            const contactPhone = s.parentPhone || s.phone;
            const attendanceRate = s.evaluations?.attendanceRate ?? 0;
            const pointsCount = s.points ?? 0;

            return (
              <article
                key={s.id}
                className="bg-white rounded-2xl border border-[#EAE0D5] p-4 shadow-sm flex flex-col justify-between gap-3.5 hover:border-[#D4AF37]/70 transition-colors"
              >
                <div className="space-y-3">
                  {/* Avatar + Name + Username */}
                  <div className="flex items-start gap-3">
                    {s.avatarUrl ? (
                      <img
                        src={s.avatarUrl}
                        alt={s.fullName}
                        referrerPolicy="no-referrer"
                        className="w-12 h-12 rounded-xl object-cover border border-[#EAE0D5] shrink-0"
                      />
                    ) : (
                      <div className="w-12 h-12 rounded-xl bg-[#FDF2F4] border border-[#EAE0D5] text-[#7A1523] flex items-center justify-center shrink-0">
                        <User className="w-5 h-5" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1 space-y-1">
                      <h3 className="font-bold text-sm text-[#2C1813] leading-snug break-words">
                        {s.fullName}
                      </h3>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {s.username && (
                          <span
                            dir="ltr"
                            className="inline-block text-[11px] font-mono text-[#755953] bg-[#FAF6EE] border border-[#EAE0D5] rounded-md px-1.5 py-0.5 truncate max-w-full"
                          >
                            @{s.username}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Grade + Parent Phone with Quick Actions */}
                  <div className="space-y-2 pt-2.5 border-t border-[#EAE0D5]/80 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[#755953] shrink-0">المرحلة:</span>
                      <span className="font-bold text-[#A46714] truncate">{s.grade}</span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[#755953] shrink-0">ولي الأمر:</span>
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          dir="ltr"
                          className="font-mono tabular-nums text-[#2C1813] truncate"
                        >
                          {contactPhone || '—'}
                        </span>
                        {contactPhone && (
                          <div className="inline-flex items-center gap-1 shrink-0">
                            <a
                              href={`tel:${contactPhone}`}
                              className="p-1.5 rounded-lg border border-[#EAE0D5] hover:border-[#7A1523] hover:bg-[#FAF6EE] text-[#2C1813] transition-colors"
                              title="اتصال هاتفي"
                            >
                              <Phone className="w-3.5 h-3.5" />
                            </a>
                            <a
                              href={buildWhatsAppUrl(
                                contactPhone,
                                `سلام ونعمة، نطمئن على ${s.fullName} من خدمة ${workspace.className}.`
                              )}
                              target="_blank"
                              rel="noreferrer"
                              className="p-1.5 rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 transition-colors"
                              title="مراسلة واتساب"
                            >
                              <MessageCircle className="w-3.5 h-3.5" />
                            </a>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Stats Pills: Attendance % & Points */}
                  <div className="grid grid-cols-2 gap-2">
                    <div className="rounded-xl bg-[#FDF2F4]/70 border border-[#7A1523]/15 px-3 py-2 flex items-center justify-between gap-2">
                      <span className="text-[11px] font-bold text-[#755953]">الحضور</span>
                      <span className="text-sm font-black font-mono tabular-nums text-[#7A1523]">
                        {attendanceRate}%
                      </span>
                    </div>
                    <div className="rounded-xl bg-[#FBF2D8]/65 border border-[#D4AF37]/30 px-3 py-2 flex items-center justify-between gap-2">
                      <span className="text-[11px] font-bold text-[#755953]">النقاط</span>
                      <span className="text-sm font-black font-mono tabular-nums text-[#A46714]">
                        {pointsCount}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Edit Profile Action Button */}
                <button
                  type="button"
                  onClick={() => {
                    setOriginalStudentUsername(s.username);
                    setSelectedStudent({ ...s });
                  }}
                  className="w-full py-2 rounded-xl border border-[#EAE0D5] bg-[#FFFDF9] hover:bg-[#FAF6EE] hover:border-[#7A1523]/30 text-xs font-bold text-[#2C1813] transition-colors cursor-pointer"
                >
                  تعديل الملف الشخصي
                </button>
              </article>
            );
          })}
        </div>
      )}

      {/* Student Detail Modal */}
      {selectedStudent && (
        <div className="fixed inset-0 w-full h-full z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4">
          <div className="bg-[#FFFDF9] border border-[#EAE0D5] rounded-3xl w-full max-w-[calc(100vw-24px)] sm:max-w-xl mx-auto max-h-[90vh] overflow-y-auto overflow-x-hidden p-4 sm:p-6 space-y-5">
            <div className="flex items-center justify-between pb-4 border-b border-[#EAE0D5]">
              <h3 className="text-lg font-extrabold text-[#2C1813]">ملف المخدوم التفصيلي</h3>
              <button
                type="button"
                onClick={() => setSelectedStudent(null)}
                className="p-2 rounded-xl hover:bg-[#FAF6EE] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveStudentDetail} className="space-y-4">
              <div className="flex items-center gap-4 p-4 rounded-2xl bg-[#FAF6EE] border border-[#EAE0D5]">
                {selectedStudent.avatarUrl ? (
                  <img
                    src={selectedStudent.avatarUrl}
                    alt={selectedStudent.fullName}
                    referrerPolicy="no-referrer"
                    className="w-16 h-16 rounded-2xl object-cover border border-[#EAE0D5]"
                  />
                ) : (
                  <div className="w-16 h-16 rounded-2xl bg-[#FDF2F4] text-[#7A1523] flex items-center justify-center">
                    <User className="w-7 h-7" />
                  </div>
                )}
                <label className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-[#FFFDF9] border border-[#EAE0D5] text-xs font-bold cursor-pointer">
                  <Upload className="w-4 h-4 text-[#7A1523]" />
                  رفع صورة شخصية
                  <input type="file" accept="image/*" onChange={handleAvatarUpload} className="hidden" />
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold mb-1">الاسم الكامل</label>
                  <input
                    type="text"
                    required
                    value={selectedStudent.fullName}
                    onChange={(e) => setSelectedStudent({ ...selectedStudent, fullName: e.target.value })}
                    className="w-full bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold mb-1">المرحلة</label>
                  <select
                    value={selectedStudent.grade}
                    onChange={(e) => setSelectedStudent({ ...selectedStudent, grade: e.target.value })}
                    className="w-full bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl px-3 py-2 text-sm"
                  >
                    {stageNames.map((g) => (
                      <option key={g} value={g}>{g}</option>
                    ))}
                    {!stageNames.includes(selectedStudent.grade) && selectedStudent.grade && (
                      <option value={selectedStudent.grade}>{selectedStudent.grade}</option>
                    )}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold mb-1">هاتف المخدوم</label>
                  <input
                    type="tel"
                    dir="ltr"
                    value={selectedStudent.phone}
                    onChange={(e) => setSelectedStudent({ ...selectedStudent, phone: e.target.value })}
                    className="w-full bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl px-3 py-2 text-sm font-mono text-left"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold mb-1">هاتف ولي الأمر</label>
                  <input
                    type="tel"
                    dir="ltr"
                    value={selectedStudent.parentPhone}
                    onChange={(e) => setSelectedStudent({ ...selectedStudent, parentPhone: e.target.value })}
                    className="w-full bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl px-3 py-2 text-sm font-mono text-left"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold mb-1">تاريخ الميلاد</label>
                  <input
                    type="date"
                    value={selectedStudent.birthDate}
                    onChange={(e) => setSelectedStudent({ ...selectedStudent, birthDate: e.target.value })}
                    className="w-full bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl px-3 py-2 text-sm font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold mb-1">اسم المستخدم</label>
                  <input
                    type="text"
                    dir="ltr"
                    value={selectedStudent.username}
                    onChange={(e) => setSelectedStudent({ ...selectedStudent, username: e.target.value })}
                    className="w-full bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl px-3 py-2 text-sm font-mono text-left"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold mb-1">العنوان</label>
                <input
                  type="text"
                  value={selectedStudent.address}
                  onChange={(e) => setSelectedStudent({ ...selectedStudent, address: e.target.value })}
                  className="w-full bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl px-3 py-2 text-sm"
                />
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-[#EAE0D5]">
                <div>
                  <label className="block text-[11px] font-bold mb-1">حفظ الآية %</label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={selectedStudent.evaluations.memoryVerse}
                    onChange={(e) =>
                      setSelectedStudent({
                        ...selectedStudent,
                        evaluations: { ...selectedStudent.evaluations, memoryVerse: Number(e.target.value) },
                      })
                    }
                    className="w-full bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl px-2.5 py-1.5 text-sm font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold mb-1">الكتاب المقدس %</label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={selectedStudent.evaluations.bibleQuiz}
                    onChange={(e) =>
                      setSelectedStudent({
                        ...selectedStudent,
                        evaluations: { ...selectedStudent.evaluations, bibleQuiz: Number(e.target.value) },
                      })
                    }
                    className="w-full bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl px-2.5 py-1.5 text-sm font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold mb-1">السلوك %</label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={selectedStudent.evaluations.behavior}
                    onChange={(e) =>
                      setSelectedStudent({
                        ...selectedStudent,
                        evaluations: { ...selectedStudent.evaluations, behavior: Number(e.target.value) },
                      })
                    }
                    className="w-full bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl px-2.5 py-1.5 text-sm font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold mb-1">إجمالي النقاط</label>
                  <input
                    type="number"
                    min={0}
                    value={selectedStudent.points}
                    onChange={(e) =>
                      setSelectedStudent({ ...selectedStudent, points: Number(e.target.value) })
                    }
                    className="w-full bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl px-2.5 py-1.5 text-sm font-mono"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between pt-4 border-t border-[#EAE0D5]">
                {isAdmin ? (
                  <button
                    type="button"
                    onClick={() => handleDeleteStudent(selectedStudent.id)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#EAE0D5] hover:bg-[#FDF2F4] text-[#7A1523] text-xs font-bold cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                    حذف المخدوم
                  </button>
                ) : (
                  <div />
                )}
                <button
                  type="submit"
                  disabled={saving}
                  className="px-6 py-2.5 rounded-xl bg-[#7A1523] hover:bg-[#620F1B] text-white text-xs font-bold cursor-pointer"
                >
                  {saving ? 'جاري الحفظ...' : 'حفظ التعديلات'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add Student Modal */}
      {showAddModal && (
        <div className="fixed inset-0 w-full h-full z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4">
          <div className="bg-[#FFFDF9] border border-[#EAE0D5] rounded-3xl w-full max-w-[calc(100vw-24px)] sm:max-w-lg mx-auto max-h-[90vh] overflow-y-auto overflow-x-hidden p-4 sm:p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-extrabold text-[#2C1813]">إضافة مخدوم جديد</h3>
              <button type="button" onClick={() => setShowAddModal(false)} className="cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleAddStudent} className="space-y-3">
              <input
                type="text"
                required
                value={addForm.fullName}
                onChange={(e) => setAddForm({ ...addForm, fullName: e.target.value })}
                placeholder="الاسم الكامل للمخدوم"
                className="w-full bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl px-3.5 py-2.5 text-sm"
              />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <select
                  value={addForm.grade}
                  onChange={(e) => setAddForm({ ...addForm, grade: e.target.value })}
                  className="bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl px-3 py-2 text-sm"
                >
                  {stageNames.map((g) => (
                    <option key={g} value={g}>{g}</option>
                  ))}
                </select>
                <select
                  value={addForm.gender}
                  onChange={(e) => setAddForm({ ...addForm, gender: e.target.value as Gender })}
                  className="bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl px-3 py-2 text-sm"
                >
                  <option value="ذكر">ذكر</option>
                  <option value="أنثى">أنثى</option>
                </select>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  type="date"
                  value={addForm.birthDate}
                  onChange={(e) => setAddForm({ ...addForm, birthDate: e.target.value })}
                  className="bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl px-3 py-2 text-sm font-mono"
                />
                <input
                  type="tel"
                  dir="ltr"
                  value={addForm.parentPhone}
                  onChange={(e) => setAddForm({ ...addForm, parentPhone: e.target.value })}
                  placeholder="هاتف ولي الأمر"
                  className="bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl px-3 py-2 text-sm font-mono text-left"
                />
              </div>
              <input
                type="text"
                value={addForm.address}
                onChange={(e) => setAddForm({ ...addForm, address: e.target.value })}
                placeholder="العنوان"
                className="w-full bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl px-3.5 py-2.5 text-sm"
              />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-[#EAE0D5]">
                <input
                  type="text"
                  dir="ltr"
                  value={addForm.username}
                  onChange={(e) => setAddForm({ ...addForm, username: e.target.value })}
                  placeholder="username (اختياري)"
                  className="bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl px-3 py-2 text-sm font-mono text-left"
                />
                <PasswordInput
                  value={addForm.tempPassword}
                  onChange={(e) => setAddForm({ ...addForm, tempPassword: e.target.value })}
                  placeholder="كلمة مرور مؤقتة"
                  defaultVisible
                  className="w-full min-h-[44px] bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl pr-3 pl-10 py-2 text-sm font-mono text-left focus:border-[#7A1523] focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={saving}
                className="w-full py-2.5 rounded-xl bg-[#7A1523] text-white text-xs font-bold cursor-pointer"
              >
                {saving ? 'جاري الإضافة...' : 'حفظ المخدوم'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Excel/CSV Importer Modal */}
      {showImportModal && (
        <div className="fixed inset-0 w-full h-full z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4">
          <div className="bg-[#FFFDF9] border border-[#EAE0D5] rounded-3xl w-full max-w-[calc(100vw-24px)] sm:max-w-2xl mx-auto max-h-[90vh] overflow-y-auto overflow-x-hidden p-4 sm:p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-extrabold text-[#2C1813]">استيراد المخدومين من Excel / CSV</h3>
              <button type="button" onClick={() => setShowImportModal(false)} className="cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-[#755953]">
              الأعمدة المدعومة: الاسم، المرحلة، النوع، تاريخ الميلاد، هاتف ولي الأمر، العنوان، اسم المستخدم، كلمة المرور.
            </p>
            <label className="block border-2 border-dashed border-[#EAE0D5] hover:border-[#7A1523] rounded-2xl p-6 text-center cursor-pointer bg-[#FAF6EE]">
              <FileUp className="w-8 h-8 text-[#7A1523] mx-auto mb-2" />
              <span className="text-xs font-bold text-[#2C1813]">اضغط لاختيار ملف .xlsx أو .csv</span>
              <input type="file" accept=".xlsx,.xls,.csv" onChange={handleFileImport} className="hidden" />
            </label>

            {importRows.length > 0 && (
              <div className="space-y-3">
                <p className="text-xs font-bold text-[#A46714]">
                  تم رصد {importRows.length} سجل جاهز للاستيراد:
                </p>
                <div className="max-h-56 overflow-y-auto border border-[#EAE0D5] rounded-2xl divide-y divide-[#EAE0D5] px-3 text-xs">
                  {importRows.slice(0, 30).map((r, i) => (
                    <div key={i} className="py-2 flex items-center justify-between">
                      <span className="font-bold">{r.fullName}</span>
                      <span className="text-[#755953]">{r.grade || stageNames[0]}</span>
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={handleConfirmImport}
                  disabled={saving}
                  className="w-full py-2.5 rounded-xl bg-[#7A1523] text-white text-xs font-bold cursor-pointer"
                >
                  {saving ? 'جاري الاستيراد...' : 'تأكيد الاستيراد وإنشاء الحسابات'}
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Leadership Batch Tools Modal */}
      {showBatchModal && isAdmin && (
        <div className="fixed inset-0 w-full h-full z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4">
          <div className="bg-[#FFFDF9] border border-[#EAE0D5] rounded-3xl w-full max-w-[calc(100vw-24px)] sm:max-w-md mx-auto max-h-[90vh] overflow-y-auto overflow-x-hidden p-4 sm:p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-extrabold text-[#2C1813]">أدوات الإدارة الجماعية</h3>
              <button type="button" onClick={() => setShowBatchModal(false)} className="cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleRunBatch} className="space-y-4">
              <select
                value={batchAction}
                onChange={(e) => setBatchAction(e.target.value as 'promote_grade' | 'delete_grade' | 'reset_points')}
                className="w-full bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl px-3.5 py-2.5 text-sm font-bold"
              >
                <option value="promote_grade">ترحيل مرحلة كاملة لمرحلة أعلى</option>
                <option value="reset_points">تصفير نقاط الترم لجميع المخدومين</option>
                <option value="delete_grade">حذف جميع مخدومي مرحلة محددة</option>
              </select>

              {batchAction !== 'reset_points' && (
                <div>
                  <label className="block text-xs font-bold mb-1">المرحلة المستهدفة</label>
                  <select
                    value={batchFromGrade}
                    onChange={(e) => setBatchFromGrade(e.target.value)}
                    className="w-full bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl px-3.5 py-2 text-sm"
                  >
                    {stageNames.map((g) => (
                      <option key={g} value={g}>{g}</option>
                    ))}
                  </select>
                </div>
              )}

              {batchAction === 'promote_grade' && (
                <div>
                  <label className="block text-xs font-bold mb-1">الترحيل إلى المرحلة</label>
                  <input
                    type="text"
                    required
                    list="workspace-stage-suggestions"
                    value={batchToGrade}
                    onChange={(e) => setBatchToGrade(e.target.value)}
                    className="w-full bg-[#FAF6EE] border border-[#EAE0D5] rounded-xl px-3.5 py-2 text-sm"
                  />
                  <datalist id="workspace-stage-suggestions">
                    {stageNames.map((g) => (
                      <option key={g} value={g} />
                    ))}
                  </datalist>
                </div>
              )}

              {batchAction !== 'promote_grade' && (
                <div>
                  <label className="block text-xs font-bold text-[#7A1523] mb-1">
                    اكتب كلمة «تأكيد» لإتمام الإجراء الحساس
                  </label>
                  <input
                    type="text"
                    required
                    value={batchKeyword}
                    onChange={(e) => setBatchKeyword(e.target.value)}
                    placeholder="تأكيد"
                    className="w-full bg-[#FDF2F4] border border-[#7A1523]/30 rounded-xl px-3.5 py-2 text-sm"
                  />
                </div>
              )}

              <button
                type="submit"
                disabled={saving}
                className="w-full py-2.5 rounded-xl bg-[#7A1523] text-white text-xs font-bold cursor-pointer"
              >
                {saving ? 'جاري التنفيذ...' : 'تنفيذ الإجراء'}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
