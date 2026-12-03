-- Isi file DMS boleh disimpan di penyimpanan objek (S3/MinIO/R2): baris blob hanya menyimpan kunci objeknya.
alter table dms_blobs add column storage_key text;
alter table dms_blobs alter column data drop not null;
alter table dms_blobs
  add constraint dms_blobs_content_check check (data is not null or storage_key is not null);
