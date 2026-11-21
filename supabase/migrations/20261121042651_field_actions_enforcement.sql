-- =============================================================================
-- NADIMu 2026 — Bahagian C: enforcement actions as named by PKD (21/11/2026).
--
-- get_reference() lists Notis Seksyen 8(1), Notis Seksyen 5 and
-- Tutup 8(3)(a) in place of Arahan Pembersihan, Kompaun Seksyen 8 and
-- Kompaun Seksyen 13. Only the list offered on the form changes: visits
-- already recorded keep their text, and save_visit still accepts any action
-- text (older app versions and queued offline records).
-- create or replace keeps the function's owner and grants.
-- =============================================================================

create or replace function public.get_reference()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'symptoms', (select coalesce(jsonb_agg(jsonb_build_object('code', code, 'label', label) order by sort_order), '[]'::jsonb)
                 from app.ref_symptoms where not is_warning),
    'warning_signs', (select coalesce(jsonb_agg(jsonb_build_object('code', code, 'label', label) order by sort_order), '[]'::jsonb)
                      from app.ref_symptoms where is_warning),
    'visit_status', jsonb_build_array(
      jsonb_build_object('code', '1', 'label', 'Dilawati'),
      jsonb_build_object('code', '2', 'label', 'Berkunci'),
      jsonb_build_object('code', '3', 'label', 'Kosong'),
      jsonb_build_object('code', '4', 'label', 'Enggan'),
      jsonb_build_object('code', '6', 'label', 'Tanah/Lot Kosong')),
    'field_actions', jsonb_build_array(
      'Pendidikan Kesihatan', 'Rujuk Klinik Kesihatan', 'Ambil Sampel', 'Notis / Kad Lawatan Ditinggalkan',
      'Notis Seksyen 8(1)', 'Notis Seksyen 5', 'Tutup 8(3)(a)', 'Tiada Tindakan (Kosong/Lot Kosong)'),
    'task_statuses', jsonb_build_array(
      'Baharu', 'Perlu Disemak', 'Ditugaskan', 'Dihubungi', 'Lawatan Dijadualkan', 'Selesai', 'Dibatalkan'),
    'priorities', jsonb_build_array(
      'Segera', 'Perlu semakan gejala', 'Perlu pengesahan', 'Susulan belum respons', 'Tiada gejala dilaporkan'),
    'rule_version', 'RULE_V1_OP_2026',
    'calc_version', 'CALC_V1'
  );
$$;
