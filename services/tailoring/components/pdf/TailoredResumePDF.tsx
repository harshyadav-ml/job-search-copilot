import React from "react";
import { Document, Page, Text, View, StyleSheet } from "@react-pdf/renderer";
import { TailoringRun } from "@/types";

const styles = StyleSheet.create({
  page: {
    flexDirection: "column",
    backgroundColor: "#ffffff",
    padding: 32,
    fontFamily: "Helvetica",
    color: "#111827",
  },
  header: {
    marginBottom: 10,
    borderBottom: "1pt solid #111827",
    paddingBottom: 6,
  },
  name: {
    fontSize: 20,
    fontWeight: "bold",
  },
  nameCompact: {
    fontSize: 17,
    fontWeight: "bold",
  },
  contactRow: {
    flexDirection: "row",
    fontSize: 9,
    color: "#374151",
    gap: 8,
    marginTop: 4,
    flexWrap: "wrap",
  },
  sectionTitle: {
    fontSize: 10.5,
    fontWeight: "bold",
    marginTop: 11,
    marginBottom: 5,
    textTransform: "uppercase",
    borderBottom: "0.75pt solid #d1d5db",
    paddingBottom: 2,
    letterSpacing: 0.4,
  },
  textBlock: {
    fontSize: 9.5,
    lineHeight: 1.4,
    color: "#1f2937",
  },
  entry: {
    marginBottom: 8,
  },
  entryHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
    marginBottom: 2,
  },
  entryTitle: {
    fontSize: 10,
    fontWeight: "bold",
    maxWidth: "75%",
  },
  entryDates: {
    fontSize: 8.5,
    color: "#4b5563",
  },
  entrySubtitle: {
    fontSize: 9,
    fontStyle: "italic",
    color: "#374151",
    marginBottom: 3,
  },
  bullet: {
    flexDirection: "row",
    marginBottom: 3,
  },
  bulletPoint: {
    width: 11,
    fontSize: 9.5,
  },
  bulletText: {
    flex: 1,
    fontSize: 9.5,
    lineHeight: 1.35,
  },
});

function cleanPdfText(value: string | undefined | null): string {
  return String(value || "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFD]/g, "")
    .trim();
}

export default function TailoredResumePDF({ run }: { run: TailoringRun }) {
  const rp = run?.resumeProfile || ({} as Partial<TailoringRun["resumeProfile"]>);
  const contact = rp?.contact || ({ name: "Candidate", email: "" } as NonNullable<TailoringRun["resumeProfile"]>["contact"]);
  const projects = Array.isArray(rp?.projects) ? rp.projects : [];
  const education = Array.isArray(rp?.education) ? rp.education : [];
  const certifications = Array.isArray(rp?.certifications) ? rp.certifications : [];
  const origExperienceList = Array.isArray(rp?.experience) ? rp.experience : [];

  const tr = run?.tailoredResume || ({} as Partial<TailoringRun["tailoredResume"]>);
  const tailoredSummary = tr?.tailoredSummary || "";
  const tailoredSkills = Array.isArray(tr?.tailoredSkills) ? tr.tailoredSkills : [];
  const tailoredExperience = Array.isArray(tr?.tailoredExperience) ? tr.tailoredExperience : [];

  const projectNameSet = new Set(projects.map((p) => (p.name || "").toLowerCase()));
  const isProjectEntry = (entry: { company: string; title: string }) =>
    (entry.title || "").toLowerCase() === "project" || projectNameSet.has((entry.company || "").toLowerCase());

  const workExperience = tailoredExperience.filter((e) => !isProjectEntry(e));
  const tailoredProjectEntries = tailoredExperience.filter((e) => isProjectEntry(e));
  const tailoredProjectMap = new Map(
    tailoredProjectEntries.map((e) => [(e.company || "").toLowerCase(), e])
  );

  const safeName = cleanPdfText(contact.name) || "Candidate";
  const cappedSkills = (tailoredSkills || []).map(cleanPdfText).filter(Boolean).slice(0, 30);
  const safeSummary = cleanPdfText(tailoredSummary);

  return (
    <Document>
      <Page size="A4" style={styles.page}>
        {/* Header */}
        <View style={styles.header}>
          <Text style={safeName.length > 35 ? styles.nameCompact : styles.name}>{safeName}</Text>
          <View style={styles.contactRow}>
            {cleanPdfText(contact.email) ? <Text>{cleanPdfText(contact.email)}</Text> : null}
            {cleanPdfText(contact.phone) ? <Text>• {cleanPdfText(contact.phone)}</Text> : null}
            {cleanPdfText(contact.location) ? <Text>• {cleanPdfText(contact.location)}</Text> : null}
            {cleanPdfText(contact.linkedin) ? <Text>• {cleanPdfText(contact.linkedin)}</Text> : null}
            {cleanPdfText(contact.github) ? <Text>• {cleanPdfText(contact.github)}</Text> : null}
          </View>
        </View>

        {/* Summary (omitted if empty per edge-cases §3.1) */}
        {safeSummary.length > 0 && (
          <View>
            <Text style={styles.sectionTitle}>Summary</Text>
            <Text style={styles.textBlock}>{safeSummary}</Text>
          </View>
        )}

        {/* Skills (capped at 30 with overflow note per edge-cases §3.1) */}
        {cappedSkills.length > 0 && (
          <View>
            <Text style={styles.sectionTitle}>Skills</Text>
            <Text style={styles.textBlock}>
              {cappedSkills.join(" • ")}
              {(tailoredSkills || []).length > 30 ? ` (+${tailoredSkills.length - 30} more)` : ""}
            </Text>
          </View>
        )}

        {/* Experience (only when candidate has actual work history) */}
        {workExperience.length > 0 && (
          <View>
            <Text style={styles.sectionTitle}>Experience</Text>
            {workExperience.map((exp, idx) => {
              const origExp = origExperienceList.find(
                (e) => e.company === exp.company && e.title === exp.title
              );
              const dateRange =
                origExp && (origExp.startDate || origExp.endDate)
                  ? [cleanPdfText(origExp.startDate), cleanPdfText(origExp.endDate)].filter(Boolean).join(" - ")
                  : "—";
              return (
                <View key={idx} style={styles.entry}>
                  <View style={styles.entryHeader} wrap={false}>
                    <Text style={styles.entryTitle}>{cleanPdfText(exp.company) || "(Organization)"}</Text>
                    <Text style={styles.entryDates}>{dateRange}</Text>
                  </View>
                  <Text style={styles.entrySubtitle}>{cleanPdfText(exp.title)}</Text>
                  {(exp.bullets || []).map((bullet, bIdx) => {
                    const textToUse = cleanPdfText(bullet.confirmed === false ? bullet.original : bullet.tailored);
                    if (!textToUse) return null;
                    return (
                      <View key={bIdx} style={styles.bullet} wrap={false}>
                        <Text style={styles.bulletPoint}>•</Text>
                        <Text style={styles.bulletText}>{textToUse}</Text>
                      </View>
                    );
                  })}
                </View>
              );
            })}
          </View>
        )}

        {/* Projects (using tailored bullets where available) */}
        {(projects.length > 0 || tailoredProjectEntries.length > 0) && (
          <View>
            <Text style={styles.sectionTitle}>Projects</Text>
            {(projects.length > 0
              ? projects
              : tailoredProjectEntries.map((tp) => ({
                  name: tp.company,
                  description: "",
                  bullets: [],
                  technologies: [],
                }))
            ).map((proj, idx) => {
              const matchedTailored = tailoredProjectMap.get((proj.name || "").toLowerCase());
              const bulletsToRender = matchedTailored
                ? (matchedTailored.bullets || []).map((b) => (b.confirmed === false ? b.original : b.tailored))
                : proj.bullets || [];

              const cleanDesc = cleanPdfText(proj.description);
              const urlPart = cleanDesc.match(/https?:\/\/\S+/i)?.[0] || "";
              const dateOrDescPart = urlPart ? cleanDesc.replace(urlPart, "").replace(/[|]/g, "").trim() : cleanDesc;

              return (
                <View key={idx} style={styles.entry}>
                  <View style={styles.entryHeader} wrap={false}>
                    <Text style={styles.entryTitle}>{cleanPdfText(proj.name)}</Text>
                    {dateOrDescPart ? <Text style={styles.entryDates}>{dateOrDescPart}</Text> : null}
                  </View>
                  {proj.technologies && proj.technologies.length > 0 ? (
                    <Text style={styles.entrySubtitle}>{proj.technologies.join(", ")}</Text>
                  ) : null}
                  {bulletsToRender.map((bullet, bIdx) => {
                    const cleanB = cleanPdfText(bullet);
                    if (!cleanB) return null;
                    return (
                      <View key={bIdx} style={styles.bullet} wrap={false}>
                        <Text style={styles.bulletPoint}>•</Text>
                        <Text style={styles.bulletText}>{cleanB}</Text>
                      </View>
                    );
                  })}
                  {urlPart ? (
                    <View style={styles.bullet} wrap={false}>
                      <Text style={styles.bulletPoint}>•</Text>
                      <Text style={styles.bulletText}>{urlPart}</Text>
                    </View>
                  ) : null}
                </View>
              );
            })}
          </View>
        )}

        {/* Education */}
        {education && education.length > 0 && (
          <View>
            <Text style={styles.sectionTitle}>Education</Text>
            {education.map((edu, idx) => (
              <View key={idx} style={styles.entry} wrap={false}>
                <View style={styles.entryHeader}>
                  <Text style={styles.entryTitle}>{cleanPdfText(edu.institution)}</Text>
                  <Text style={styles.entryDates}>{cleanPdfText(edu.graduationDate) || "—"}</Text>
                </View>
                <Text style={styles.entrySubtitle}>
                  {cleanPdfText(edu.degree)}
                  {cleanPdfText(edu.field) ? ` in ${cleanPdfText(edu.field)}` : ""}
                  {cleanPdfText(edu.gpa) ? ` (GPA: ${cleanPdfText(edu.gpa)})` : ""}
                </Text>
              </View>
            ))}
          </View>
        )}

        {/* Certifications */}
        {certifications && certifications.length > 0 && (
          <View>
            <Text style={styles.sectionTitle}>Certifications</Text>
            <Text style={styles.textBlock}>{certifications.map(cleanPdfText).filter(Boolean).join(" • ")}</Text>
          </View>
        )}
      </Page>
    </Document>
  );
}
