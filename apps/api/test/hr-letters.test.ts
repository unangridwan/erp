import { businessToday } from "@erp/shared";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { client, createApp, hasDb, signup } from "./helpers.js";

type Api = ReturnType<typeof client>;

const inDays = (n: number) => businessToday(new Date(Date.now() + n * 864e5));

describe.skipIf(!hasDb)(
  "Kontrak & surat: jenis karyawan, NPP, template surat, mutasi antar perusahaan",
  { timeout: 60_000 },
  () => {
    let app: INestApplication;
    let a: Api & { slug: string };
    let staff: Api;
    let hqId = "";
    let subId = "";
    let dewi = "";
    let dewiContract = "";

    beforeAll(async () => {
      app = await createApp();
      a = await signup(app, "letters");
      const me = (await a.get("/auth/me")).body;
      hqId = me.activeCompanyId;
      const role = (await a.post("/roles", { code: "staf", name: "Staf", permissions: [] }).expect(201)).body
        .id;
      await a
        .post("/users", {
          name: "Staf",
          email: "staf@example.com",
          password: "rahasia123",
          roleIds: [role],
          companyIds: [hqId],
        })
        .expect(201);
      staff = client(
        app,
        (
          await request(app.getHttpServer())
            .post("/auth/login")
            .send({ tenantSlug: a.slug, email: "staf@example.com", password: "rahasia123" })
            .expect(200)
        ).body.token,
      );
      const hired = (
        await a
          .post("/employees", {
            name: "Dewi Lestari",
            birthPlace: "Bandung",
            contract: { contractType: "pkwtt", dateStart: inDays(-100), wage: 6000000, probationMonths: 3 },
          })
          .expect(201)
      ).body;
      dewi = hired.id;
      dewiContract = hired.contractId;
    });
    afterAll(() => app?.close());

    it("jenis karyawan & NPP tercatat di riwayat; lulus percobaan → tetap", async () => {
      await a.patch(`/employees/${dewi}`, { employmentType: "probation" }).expect(200);
      const before = (await a.get(`/employees/${dewi}`).expect(200)).body.employeeNumber as string;
      await a.patch(`/employees/${dewi}`, { employeeNumber: "NPP-0001" }).expect(200);
      await a.post(`/contracts/${dewiContract}/probation`, { result: "passed" }).expect(200);
      const emp = (await a.get(`/employees/${dewi}`).expect(200)).body;
      expect(emp).toMatchObject({ employeeNumber: "NPP-0001", employmentType: "permanent" });
      const history = (await a.get(`/employees/${dewi}/history`).expect(200)).body.history as {
        kind: string;
        oldValue: string | null;
        newValue: string | null;
      }[];
      expect(history).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: "number", oldValue: before, newValue: "NPP-0001" }),
          expect.objectContaining({ kind: "employment_type", oldValue: "Masa percobaan", newValue: "Tetap" }),
        ]),
      );
      await a.patch(`/employees/${dewi}`, { employmentType: "magang" }).expect(400);
    });

    it("template surat: bawaan sistem, template perusahaan (satu bawaan per jenis), pratinjau & PDF", async () => {
      const defaults = (await a.get("/letter-templates/defaults").expect(200)).body;
      expect(defaults.map((d: { kind: string }) => d.kind)).toEqual(["appointment", "decree", "reference"]);
      // Tanpa template perusahaan: template sistem.
      const sys = (await a.get(`/employees/${dewi}/reference-letter?format=json&purpose=KPR`).expect(200))
        .body;
      expect(sys.title).toBe("SURAT KETERANGAN KERJA");
      expect(sys.body).toContain("Dewi Lestari");
      expect(sys.body).toContain("NPP-0001");
      expect(sys.body).toContain("keperluan KPR");
      expect(sys.body).toContain("karyawan aktif");

      await staff
        .post("/letter-templates", { kind: "reference", name: "X", title: "X", body: "X" })
        .expect(403);
      const t1 = (
        await a
          .post("/letter-templates", {
            kind: "reference",
            name: "Keterangan kerja HRD",
            title: "KETERANGAN KERJA {perusahaan}",
            body: "{nama} ({no_karyawan}) bekerja sejak {tanggal_masuk}, masa kerja {masa_kerja}. Tertanda {penandatangan}.",
            signerName: "Hana HRD",
            isDefault: true,
          })
          .expect(201)
      ).body;
      const t2 = (
        await a
          .post("/letter-templates", {
            kind: "reference",
            name: "Versi 2",
            title: "V2",
            body: "{nama}",
            isDefault: true,
          })
          .expect(201)
      ).body;
      const list = (await a.get("/letter-templates?kind=reference").expect(200)).body as {
        id: string;
        isDefault: boolean;
      }[];
      expect(list.find((t) => t.id === t1.id)?.isDefault).toBe(false);
      expect(list.find((t) => t.id === t2.id)?.isDefault).toBe(true);
      const chosen = (
        await a
          .get(`/employees/${dewi}/reference-letter?format=json&templateId=${t1.id}&number=001/HRD/2026`)
          .expect(200)
      ).body;
      expect(chosen.body).toMatch(
        /^Dewi Lestari \(NPP-0001\) bekerja sejak .+, masa kerja 3 bulan\. Tertanda Hana HRD\.$/,
      );
      const pdf = await a.get(`/employees/${dewi}/reference-letter`).expect(200);
      expect(pdf.headers["content-type"]).toMatch(/pdf/);
      // Surat pengangkatan memakai template sistem (belum ada template perusahaan).
      const appointment = await a.get(`/contracts/${dewiContract}/appointment-letter`).expect(200);
      expect(appointment.headers["content-type"]).toMatch(/pdf/);
      await a.delete(`/letter-templates/${t2.id}`).expect(204);
    });

    it("SK mutasi/promosi dari data mutasi", async () => {
      const job = (await a.post("/job-positions", { name: "Supervisor" }).expect(201)).body.id;
      const m = (
        await a
          .post("/employee-movements", {
            employeeId: dewi,
            kind: "promotion",
            decreeNo: "SK-001/2026",
            effectiveDate: inDays(1),
            toJobId: job,
            newWage: "7500000",
            reason: "kinerja sangat baik",
          })
          .expect(201)
      ).body;
      const sk = (await a.get(`/employee-movements/${m.id}/decree?format=json`).expect(200)).body;
      expect(sk.title).toBe("SURAT KEPUTUSAN");
      expect(sk.body).toContain("Nomor: SK-001/2026");
      expect(sk.body).toContain("Promosi");
      expect(sk.body).toContain("- Jabatan: - → Supervisor");
      expect(sk.body).toContain("Rp 7.500.000");
      expect(sk.body).toContain("kinerja sangat baik");
      expect((await a.get(`/employee-movements/${m.id}/decree`).expect(200)).headers["content-type"]).toMatch(
        /pdf/,
      );
    });

    it("mutasi antar perusahaan grup: rekaman lama diakhiri (bukan turnover), rekaman baru + NPP baru + draf kontrak", async () => {
      subId = (
        await a
          .post("/companies", {
            code: "SUB",
            name: "PT Anak Surat",
            entityType: "subsidiary",
            currencyCode: "IDR",
            parentId: hqId,
          })
          .expect(201)
      ).body.id;
      const sub = client(app, a.token, subId);
      const subDept = (await sub.post("/departments", { name: "Operasional Anak" }).expect(201)).body.id;
      const hqDept = (await a.post("/departments", { name: "Operasional Induk" }).expect(201)).body.id;
      // Departemen perusahaan asal ditolak untuk mutasi antar perusahaan; perusahaan tujuan wajib diisi.
      await a
        .post("/employee-movements", {
          employeeId: dewi,
          kind: "company_transfer",
          effectiveDate: inDays(5),
          toCompanyId: subId,
          toDepartmentId: hqDept,
        })
        .expect(400);
      await a
        .post("/employee-movements", { employeeId: dewi, kind: "company_transfer", effectiveDate: inDays(5) })
        .expect(400);
      await a
        .post("/employee-movements", {
          employeeId: dewi,
          kind: "company_transfer",
          effectiveDate: inDays(5),
          toCompanyId: hqId,
        })
        .expect(400);
      const m = (
        await a
          .post("/employee-movements", {
            employeeId: dewi,
            kind: "company_transfer",
            decreeNo: "SK-002/2026",
            effectiveDate: inDays(5),
            toCompanyId: subId,
            toDepartmentId: subDept,
          })
          .expect(201)
      ).body;
      // Promosi yang masih draf menghalangi? Tidak: mutasi berdiri sendiri.
      const done = (await a.post(`/employee-movements/${m.id}/apply`).expect(200)).body;
      expect(done.state).toBe("done");
      expect(done.newEmployeeId).toBeTruthy();

      const old = (await a.get(`/employees/${dewi}`).expect(200)).body;
      expect(old).toMatchObject({ resignDate: inDays(4), resignReason: "group_transfer", active: false });
      const fresh = (await sub.get(`/employees/${done.newEmployeeId}`).expect(200)).body;
      expect(fresh).toMatchObject({
        name: "Dewi Lestari",
        birthPlace: "Bandung",
        joinDate: inDays(5),
        departmentId: subDept,
        transferredFromId: dewi,
        employmentType: "permanent",
      });
      expect(fresh.employeeNumber).not.toBe("NPP-0001");
      const contracts = (await sub.get(`/contracts?employeeId=${done.newEmployeeId}`).expect(200)).body;
      const items = Array.isArray(contracts) ? contracts : contracts.items;
      expect(items).toEqual([
        expect.objectContaining({ state: "draft", wage: "6000000.00", dateStart: inDays(5) }),
      ]);
      const hist = (await sub.get(`/employees/${done.newEmployeeId}/history`).expect(200)).body.history;
      expect(hist).toEqual(
        expect.arrayContaining([expect.objectContaining({ kind: "company", oldValue: "NPP-0001" })]),
      );

      // Analitik: bukan karyawan keluar.
      const year = Number(inDays(4).slice(0, 4));
      if (inDays(4) <= businessToday()) {
        const an = (await a.get(`/hr/analytics?year=${year}`).expect(200)).body;
        expect(an.summary.leavers).toBe(0);
      }
      // SK mutasi antar perusahaan menyebut perusahaan tujuan.
      const sk = (await a.get(`/employee-movements/${m.id}/decree?format=json`).expect(200)).body;
      expect(sk.body).toContain("PT Anak Surat");
    });
  },
);
