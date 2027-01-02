import assert from "node:assert/strict";
import test from "node:test";
import {
  buildCertificateData,
  buildCertificateFileName,
  generateCertificatePdf,
} from "../src/utils/certificatePdfGenerator";

test("generateCertificatePdf renders a valid non-empty PDF binary and safe filename", async () => {
  const cert = buildCertificateData(
    {
      id: "sess_abc123_xyz789",
      teacherId: "mentor_uid",
      learnerId: "learner_uid",
      teacherName: "Zaid Nafees Siddiqui",
      learnerName: "Awais Nafees",
      skillName: "English",
      teachSkill: "Python",
      status: "Completed",
      duration: 30,
      actualDuration: 1,
      completedAt: new Date("2026-11-26T08:00:00Z"),
      rating: 5,
    } as any,
    "learner_uid",
    {
      mentor_uid: {
        uid: "mentor_uid",
        fullName: "Zaid Nafees Siddiqui",
        username: "zaidnafeessiddiqui",
        verified: true,
        verificationTier: "notable",
      } as any,
    },
    {
      uid: "learner_uid",
      fullName: "Awais Nafees",
      username: "awaisnafees8321",
    } as any
  );

  const fileName = buildCertificateFileName(cert);
  assert.ok(fileName.endsWith(".pdf"));
  assert.ok(fileName.length <= 120);

  const pdfDoc = await generateCertificatePdf(cert);
  const buffer = pdfDoc.output("arraybuffer");
  assert.ok(buffer.byteLength > 2000);

  const header = Buffer.from(buffer.slice(0, 5)).toString("ascii");
  assert.equal(header, "%PDF-");
});
