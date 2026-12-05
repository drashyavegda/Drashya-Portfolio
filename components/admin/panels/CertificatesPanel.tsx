'use client';

import { useState } from 'react';
import { ArrowLeft, ChevronDown, ChevronUp, Eye, EyeOff, Plus, Sparkles, Loader2 } from 'lucide-react';
import type { PanelProps } from '../AdminDashboard';
import {
  AdminCard,
  ConfirmDialog,
  EmptyRow,
  FileUploadField,
  ItemRow,
  SaveBar,
  SelectField,
  TextField,
  TextAreaField,
  useToast,
} from '../ui';
import { AdminApiError, createItem, deleteItem, updateItem, uploadFile } from '@/lib/admin-api';
import type { Certificate, LearningTopic } from '@/lib/types';
import { formatDate } from '@/lib/utils';

type Mode = 'list' | 'edit-cert' | 'new-cert' | 'edit-topic' | 'new-topic';

export default function CertificatesPanel({ snap, applySnapshot }: PanelProps) {
  const toast = useToast();
  const [mode, setMode] = useState<Mode>('list');
  const [certId, setCertId] = useState<string | null>(null);
  const [topicId, setTopicId] = useState<string | null>(null);
  const [certForm, setCertForm] = useState<Omit<Certificate, 'id'>>({ title: '', org: '', date: null, file: null, kind: 'image', visible: true, order: 99 });
  const [topicForm, setTopicForm] = useState<Omit<LearningTopic, 'id'>>({ title: '', note: '' });
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [toDelete, setToDelete] = useState<{ type: 'cert' | 'topic'; id: string; title: string } | null>(null);

  const startNewCert = () => {
    setCertForm({ title: '', org: '', date: null, file: null, kind: 'image', visible: true, order: snap.certificates.length });
    setCertId(null);
    setMode('new-cert');
  };
  const startEditCert = (c: Certificate) => {
    const { id, ...rest } = c;
    setCertForm(rest);
    setCertId(id);
    setMode('edit-cert');
  };
  const startNewTopic = () => {
    setTopicForm({ title: '', note: '' });
    setTopicId(null);
    setMode('new-topic');
  };
  const startEditTopic = (t: LearningTopic) => {
    const { id, ...rest } = t;
    setTopicForm(rest);
    setTopicId(id);
    setMode('edit-topic');
  };

  const importCertificate = async (file: File) => {
    setImporting(true);
    try {
      const data = new FormData();
      data.append('kind', 'certificate');
      data.append('file', file);
      const response = await fetch('/api/admin/import', { method: 'POST', body: data });
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.error || 'Certificate analysis failed.');
      const extracted = result.data as { title?: string; org?: string; date?: string };
      const fileUrl = await uploadFile(file, 'certificates');
      setCertForm((f) => ({
        ...f,
        title: extracted.title || f.title,
        org: extracted.org || f.org,
        date: extracted.date || f.date,
        file: fileUrl,
        visible: false,
        kind: file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf') ? 'pdf' : 'image',
      }));
      toast('success', 'Certificate details extracted. Review them before saving.');
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Certificate import failed.');
    } finally {
      setImporting(false);
    }
  };

  const sortedCertificates = [...snap.certificates].sort((a, b) => (a.order ?? snap.certificates.indexOf(a)) - (b.order ?? snap.certificates.indexOf(b)));

  const moveCertificate = async (index: number, direction: -1 | 1) => {
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= sortedCertificates.length) return;
    const current = sortedCertificates[index];
    const target = sortedCertificates[targetIndex];
    try {
      const currentOrder = current.order ?? index;
      const targetOrder = target.order ?? targetIndex;
      await updateItem('certificates', current.id, { ...current, order: targetOrder });
      const snapshot = await updateItem('certificates', target.id, { ...target, order: currentOrder });
      applySnapshot(snapshot);
      toast('success', 'Certificate order updated.');
    } catch (err) {
      toast('error', err instanceof AdminApiError ? err.message : 'Could not reorder certificates.');
    }
  };

  const saveCert = async () => {
    if (!certForm.title.trim()) {
      toast('error', 'Certificate title is required.');
      return;
    }
    setSaving(true);
    try {
      const payload = { ...certForm, order: certForm.order ?? snap.certificates.length };
      const snapshot = certId
        ? await updateItem('certificates', certId, payload)
        : await createItem('certificates', payload);
      applySnapshot(snapshot);
      toast('success', certId ? 'Certificate updated.' : 'Certificate added.');
      setMode('list');
    } catch (err) {
      toast('error', err instanceof AdminApiError ? err.message : 'Failed to save certificate.');
    } finally {
      setSaving(false);
    }
  };

  const toggleVisibility = async (certificate: Certificate) => {
    try {
      const snapshot = await updateItem('certificates', certificate.id, { ...certificate, visible: certificate.visible === false });
      applySnapshot(snapshot);
      toast('success', certificate.visible === false ? 'Certificate is now visible on the website.' : 'Certificate hidden from the website.');
    } catch (err) {
      toast('error', err instanceof AdminApiError ? err.message : 'Could not update certificate visibility.');
    }
  };

  const saveTopic = async () => {
    if (!topicForm.title.trim()) {
      toast('error', 'Topic title is required.');
      return;
    }
    setSaving(true);
    try {
      const snapshot = topicId ? await updateItem('learning', topicId, topicForm) : await createItem('learning', topicForm);
      applySnapshot(snapshot);
      toast('success', topicId ? 'Learning topic updated.' : 'Learning topic added.');
      setMode('list');
    } catch (err) {
      toast('error', err instanceof AdminApiError ? err.message : 'Failed to save topic.');
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!toDelete) return;
    try {
      const entity = toDelete.type === 'cert' ? 'certificates' : 'learning';
      const snapshot = await deleteItem(entity, toDelete.id);
      applySnapshot(snapshot);
      toast('success', `Deleted "${toDelete.title}".`);
    } catch (err) {
      toast('error', err instanceof AdminApiError ? err.message : 'Failed to delete.');
    } finally {
      setToDelete(null);
    }
  };

  if (mode === 'new-cert' || mode === 'edit-cert') {
    return (
      <div className="space-y-6">
        <button type="button" onClick={() => setMode('list')} className="inline-flex items-center gap-2 font-mono text-xs text-muted hover:text-neon">
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> Back to certificates
        </button>
        <AdminCard title={certId ? 'Edit participation certificate' : 'Add participation certificate'} description="Only upload genuine certificates (PDF, JPG or PNG).">
          <div className="mb-5 rounded-xl border border-dashed border-neon/30 bg-neon/5 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="flex items-center gap-2 text-sm font-semibold"><Sparkles className="h-4 w-4 text-neon" /> AI certificate import</p>
                <p className="mt-1 text-xs text-muted">Upload a PDF or image. AI extracts the title, issuer and date, then uploads the original file.</p>
              </div>
              <label className="btn-ghost !px-3 !py-2 text-xs cursor-pointer">
                {importing ? <><Loader2 className="mr-2 inline h-3.5 w-3.5 animate-spin" /> Analysing…</> : 'Choose certificate'}
                <input type="file" className="sr-only" accept=".pdf,.jpg,.jpeg,.png,.webp,application/pdf,image/jpeg,image/png,image/webp" disabled={importing} onChange={(e) => { const file = e.target.files?.[0]; if (file) void importCertificate(file); e.currentTarget.value = ''; }} />
              </label>
            </div>
          </div>
          <div className="grid gap-5 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <TextField label="Title" value={certForm.title} onChange={(v) => setCertForm((f) => ({ ...f, title: v }))} required placeholder="e.g. Agentic AI — Participation Certificate" />
            </div>
            <TextField label="Issuing organization" value={certForm.org} onChange={(v) => setCertForm((f) => ({ ...f, org: v }))} placeholder="Event organizer / platform" />
            <TextField label="Date" type="date" value={certForm.date ?? ''} onChange={(v) => setCertForm((f) => ({ ...f, date: v || null }))} />
            <SelectField
              label="File type"
              value={certForm.kind}
              onChange={(v) => setCertForm((f) => ({ ...f, kind: v as 'pdf' | 'image' }))}
              options={[
                { value: 'image', label: 'Image (JPG / PNG / WebP)' },
                { value: 'pdf', label: 'PDF document' },
              ]}
            />
            <SelectField
              label="Visibility"
              value={certForm.visible === false ? 'private' : 'public'}
              onChange={(v) => setCertForm((f) => ({ ...f, visible: v === 'public' }))}
              options={[
                { value: 'public', label: 'Public — visible to visitors' },
                { value: 'private', label: 'Private — admin only' },
              ]}
            />
            <div className="sm:col-span-2">
              <FileUploadField
                label="Certificate file"
                value={certForm.file}
                onChange={(url) => setCertForm((f) => ({ ...f, file: url, kind: url?.toLowerCase().endsWith('.pdf') ? 'pdf' : f.kind }))}
                folder="certificates"
                accept="application/pdf,image/jpeg,image/png,image/webp"
                kind={certForm.kind}
              />
            </div>
          </div>
          <SaveBar saving={saving} onSave={() => void saveCert()} onCancel={() => setMode('list')} />
        </AdminCard>
      </div>
    );
  }

  if (mode === 'new-topic' || mode === 'edit-topic') {
    return (
      <div className="space-y-6">
        <button type="button" onClick={() => setMode('list')} className="inline-flex items-center gap-2 font-mono text-xs text-muted hover:text-neon">
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> Back to certificates
        </button>
        <AdminCard title={topicId ? 'Edit learning topic' : 'Add learning topic'} description="Learning topics are displayed honestly as in-progress — never as completed certifications.">
          <div className="grid gap-5">
            <TextField label="Topic title" value={topicForm.title} onChange={(v) => setTopicForm((f) => ({ ...f, title: v }))} required placeholder="e.g. Machine Learning" />
            <TextAreaField label="Note" value={topicForm.note} onChange={(v) => setTopicForm((f) => ({ ...f, note: v }))} rows={2} />
          </div>
          <SaveBar saving={saving} onSave={() => void saveTopic()} onCancel={() => setMode('list')} />
        </AdminCard>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <header>
        <h1 className="font-display text-2xl font-bold">Certificates Management</h1>
        <p className="mt-1 text-sm text-muted">Participation certificates and active learning topics — kept clearly separate.</p>
      </header>

      <AdminCard
        title={`A · Participation Certificates (${snap.certificates.length})`}
        description="Upload PDFs or images. Public site offers View + Download once a file exists."
        action={
          <button type="button" onClick={startNewCert} className="btn-primary !px-3.5 !py-2 text-xs">
            <Plus className="h-3.5 w-3.5" aria-hidden /> Add certificate
          </button>
        }
      >
        {snap.certificates.length === 0 ? (
          <EmptyRow message="No certificates yet." />
        ) : (
          <ul className="space-y-2">
            {sortedCertificates.map((c, index) => (
              <ItemRow
                key={c.id}
                title={c.title}
                subtitle={`${c.org || 'org pending'}${c.date ? ` · ${formatDate(c.date)}` : ''}`}
                badges={
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="chip !px-2 !py-0.5 font-mono text-[10px]">#{index + 1}</span>
                    <button type="button" onClick={() => void moveCertificate(index, -1)} disabled={index === 0} aria-label={`Move ${c.title} up`} className="rounded-lg border border-line/25 p-1 text-muted hover:text-neon disabled:opacity-30"><ChevronUp className="h-3 w-3" /></button>
                    <button type="button" onClick={() => void moveCertificate(index, 1)} disabled={index === sortedCertificates.length - 1} aria-label={`Move ${c.title} down`} className="rounded-lg border border-line/25 p-1 text-muted hover:text-neon disabled:opacity-30"><ChevronDown className="h-3 w-3" /></button>
                    <span className={`chip !px-2 !py-0.5 font-mono text-[10px] ${c.visible === false ? '!text-amber-400' : '!text-emerald-400'}`}>
                      {c.visible === false ? 'hidden' : 'public'}
                    </span>
                    {c.file ? (
                      <a href={c.file} target="_blank" rel="noopener noreferrer" className="chip !px-2 !py-0.5 font-mono text-[10px] !text-emerald-400">
                        {c.kind === 'pdf' ? 'PDF ↗' : 'file ↗'}
                      </a>
                    ) : (
                      <span className="chip !px-2 !py-0.5 font-mono text-[10px] !text-amber-400">file pending</span>
                    )}
                    <button
                      type="button"
                      onClick={() => void toggleVisibility(c)}
                      className="inline-flex items-center gap-1 rounded-lg border border-line/25 px-2 py-1 text-[10px] text-muted transition-colors hover:border-neon/40 hover:text-neon"
                      aria-label={c.visible === false ? `Show ${c.title} on website` : `Hide ${c.title} from website`}
                    >
                      {c.visible === false ? <Eye className="h-3 w-3" aria-hidden /> : <EyeOff className="h-3 w-3" aria-hidden />}
                      {c.visible === false ? 'Show' : 'Hide'}
                    </button>
                  </div>
                }
                onEdit={() => startEditCert(c)}
                onDelete={() => setToDelete({ type: 'cert', id: c.id, title: c.title })}
              />
            ))}
          </ul>
        )}
      </AdminCard>

      <AdminCard
        title={`B · Learning Topics (${snap.learning.length})`}
        description="Shown under “Learning & Certifications” with an explicit in-progress label. Add genuine certifications here once completed."
        action={
          <button type="button" onClick={startNewTopic} className="btn-ghost !px-3.5 !py-2 text-xs">
            <Plus className="h-3.5 w-3.5" aria-hidden /> Add topic
          </button>
        }
      >
        {snap.learning.length === 0 ? (
          <EmptyRow message="No learning topics yet." />
        ) : (
          <ul className="space-y-2">
            {snap.learning.map((t) => (
              <ItemRow
                key={t.id}
                title={t.title}
                subtitle={t.note || undefined}
                onEdit={() => startEditTopic(t)}
                onDelete={() => setToDelete({ type: 'topic', id: t.id, title: t.title })}
              />
            ))}
          </ul>
        )}
      </AdminCard>

      <ConfirmDialog
        open={Boolean(toDelete)}
        title={`Delete this ${toDelete?.type === 'cert' ? 'certificate' : 'learning topic'}?`}
        message={`"${toDelete?.title}" will be permanently removed.`}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setToDelete(null)}
      />
    </div>
  );
}
