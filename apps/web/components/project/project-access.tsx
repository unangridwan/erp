"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "../../lib/api";
import { useI18n } from "../../lib/i18n";
import { can } from "../../lib/resources";
import { ask, toast } from "../feedback";
import { useMe } from "../me-context";
import { RefSelect } from "../ref-select";
import { errorText, type Project } from "./common";
import { PeopleRoles } from "./people-roles";
import { PlaceFields } from "./place-fields";
import { projectTreeChanged, type AccessUser } from "./spaces-api";

interface Access {
  privacy: "space" | "private";
  restricted: boolean;
  canManage: boolean;
  users: AccessUser[];
  guests: {
    id: string;
    partnerId: string;
    name: string;
    email: string | null;
    canComment: boolean;
    portal: "active" | "invited" | "none";
  }[];
  sharedTasks: number;
}

/** Tab Akses: letak proyek, privasi & orang, serta tamu portal pelanggan. */
export function ProjectAccess({ project, onChanged }: { project: Project; onChanged: () => void }) {
  const { l } = useI18n();
  const me = useMe();
  const [data, setData] = useState<Access | null>(null);
  const [privacy, setPrivacy] = useState<Access["privacy"]>("space");
  const [users, setUsers] = useState<AccessUser[]>([]);
  const [place, setPlace] = useState({
    spaceId: project.space?.id ?? "",
    folderId: project.folder?.id ?? "",
  });
  const [guest, setGuest] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const show = useCallback((a: Access) => {
    setData(a);
    setPrivacy(a.privacy);
    setUsers(a.users);
  }, []);
  useEffect(() => {
    api<Access>(`/projects/${project.id}/access`).then(show, (e) => setError(errorText(e)));
  }, [project.id, show]);

  const run = async (fn: () => Promise<Access | void>, done: string) => {
    setBusy(true);
    try {
      const a = await fn();
      if (a) show(a);
      toast.success(done);
      projectTreeChanged();
      onChanged();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  if (error)
    return (
      <p className="error" role="alert">
        {error}
      </p>
    );
  if (!data) return <p className="muted">{l("Memuat…", "Loading…")}</p>;
  const ro = !data.canManage;
  const base = `/projects/${project.id}`;
  const portalLabel = {
    active: l("Portal aktif", "Portal active"),
    invited: l("Menunggu undangan diterima", "Invitation pending"),
    none: l("Belum diundang", "Not invited"),
  };
  const invite = (partnerId: string) =>
    run(
      async () => {
        await api(`/partners/${partnerId}/portal-invite`, { method: "POST", body: {} });
        return api<Access>(`${base}/access`);
      },
      l("Undangan portal terkirim", "Portal invitation sent"),
    );

  return (
    <div className="stack access-panel">
      {ro && (
        <p className="notice">
          {l(
            "Hanya manajer/pemilik proyek yang bisa mengubah akses.",
            "Only the project manager/owners can change access.",
          )}
        </p>
      )}
      <section>
        <h3>{l("Letak proyek", "Location")}</h3>
        <div className="inline-panel">
          <PlaceFields {...place} disabled={ro || busy} onChange={setPlace} />
          {!ro && (
            <button
              type="button"
              disabled={
                busy ||
                !place.spaceId ||
                (place.spaceId === project.space?.id && place.folderId === (project.folder?.id ?? ""))
              }
              onClick={() =>
                void run(
                  async () => {
                    await api(`${base}/location`, {
                      method: "PUT",
                      body: { spaceId: place.spaceId, folderId: place.folderId || null },
                    });
                  },
                  l("Proyek dipindah", "Project moved"),
                )
              }
            >
              {l("Pindahkan", "Move")}
            </button>
          )}
        </div>
      </section>

      <section>
        <h3>{l("Siapa yang bisa membuka proyek ini", "Who can open this project")}</h3>
        <div className="radio-set" role="radiogroup" aria-label={l("Privasi proyek", "Project privacy")}>
          <label className="check">
            <input
              type="radio"
              name="project-privacy"
              checked={privacy === "space"}
              disabled={ro}
              onChange={() => setPrivacy("space")}
            />{" "}
            {l("Mengikuti ruang", "Follow the space")}
            {project.space ? ` (${project.space.name})` : ""}
          </label>
          <label className="check">
            <input
              type="radio"
              name="project-privacy"
              checked={privacy === "private"}
              disabled={ro}
              onChange={() => setPrivacy("private")}
            />{" "}
            🔒{" "}
            {l(
              "Privat: hanya manajer, anggota proyek, dan orang di bawah",
              "Private: only the manager, project members, and people below",
            )}
          </label>
        </div>
        <PeopleRoles
          value={users}
          onChange={setUsers}
          disabled={ro}
          empty={l("Belum ada akses khusus per orang.", "No per-person access yet.")}
        />
        <p className="muted small">
          {l(
            "Peran per orang mengalahkan peran di ruang. Pemegang hak Kelola Proyek selalu bisa membuka semua proyek, dan laporan BI/KPI tetap menghitung proyek privat.",
            "Per-person roles override space roles. Users with the Manage Projects permission can always open every project, and BI/KPI reports still count private projects.",
          )}
        </p>
        {!ro && (
          <div className="form-actions">
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() =>
                void run(
                  () =>
                    api<Access>(`${base}/access`, {
                      method: "PUT",
                      body: { privacy, users: users.map((u) => ({ userId: u.userId, role: u.role })) },
                    }),
                  l("Akses disimpan", "Access saved"),
                )
              }
            >
              {l("Simpan akses", "Save access")}
            </button>
          </div>
        )}
      </section>

      <section>
        <h3>{l("Tamu portal pelanggan", "Customer portal guests")}</h3>
        <p className="muted">
          {l(
            `Tamu hanya melihat tugas yang ditandai "Tampilkan ke tamu" (${data.sharedTasks} tugas) dan milestone tanpa nilai uang. Komentar internal tidak pernah terlihat.`,
            `Guests only see tasks marked "Show to guests" (${data.sharedTasks} tasks) and milestones without amounts. Internal comments are never visible.`,
          )}
        </p>
        {data.guests.length === 0 && <p className="muted">{l("Belum ada tamu.", "No guests yet.")}</p>}
        <ul className="people-role-list">
          {data.guests.map((g) => (
            <li key={g.id}>
              <span className="people-role-name">
                <strong>{g.name}</strong>{" "}
                <small className="muted">{g.email ?? l("tanpa email", "no email")}</small>
              </span>
              <span className={`badge ${g.portal === "active" ? "ok" : "warn"}`}>
                {portalLabel[g.portal]}
              </span>
              {!ro && g.portal !== "active" && can(me.permissions, "partner.write") && (
                <button type="button" disabled={busy || !g.email} onClick={() => void invite(g.partnerId)}>
                  {g.portal === "invited" ? l("Undang ulang", "Resend") : l("Undang ke portal", "Invite")}
                </button>
              )}
              <label className="check">
                <input
                  type="checkbox"
                  checked={g.canComment}
                  disabled={ro || busy}
                  onChange={() =>
                    void run(
                      () =>
                        api<Access>(`${base}/guests`, {
                          method: "POST",
                          body: { partnerId: g.partnerId, canComment: !g.canComment },
                        }),
                      l("Tamu disimpan", "Guest saved"),
                    )
                  }
                />{" "}
                {l("Boleh komentar", "Can comment")}
              </label>
              {!ro && (
                <button
                  type="button"
                  className="link danger"
                  onClick={async () => {
                    if (
                      !(await ask({
                        message: l(`Hapus tamu ${g.name}?`, `Remove guest ${g.name}?`),
                        danger: true,
                      }))
                    )
                      return;
                    void run(
                      async () => {
                        await api(`${base}/guests/${g.partnerId}/remove`, { method: "POST" });
                        return api<Access>(`${base}/access`);
                      },
                      l("Tamu dihapus", "Guest removed"),
                    );
                  }}
                >
                  {l("Hapus", "Remove")}
                </button>
              )}
            </li>
          ))}
        </ul>
        {!ro && (
          <div className="inline-panel">
            <label className="field">
              <span>{l("Tambah tamu (kontak pelanggan)", "Add guest (customer contact)")}</span>
              <RefSelect
                name="guest"
                resource="partners"
                filter={(r) => !!r.isCustomer && !data.guests.some((g) => g.partnerId === r.id)}
                display="name"
                value={guest}
                onChange={setGuest}
              />
            </label>
            <button
              type="button"
              disabled={!guest || busy}
              onClick={() =>
                void run(
                  async () => {
                    const a = await api<Access>(`${base}/guests`, {
                      method: "POST",
                      body: { partnerId: guest },
                    });
                    setGuest("");
                    return a;
                  },
                  l("Tamu ditambahkan", "Guest added"),
                )
              }
            >
              {l("Tambah tamu", "Add guest")}
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
