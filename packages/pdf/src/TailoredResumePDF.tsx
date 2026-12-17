import React from "react";
import type {
  Document,
  Font,
  Link,
  Page,
  StyleSheet,
  Text,
  View,
} from "@react-pdf/renderer";
import { ensurePdfFontsRegistered, PDF_FONT_FAMILY } from "./fonts.js";
import {
  ACCENT_NAVY,
  RESUME_MARGIN_LR_PT,
  RESUME_MARGIN_TB_PT,
  cleanPdfText,
  formatContactHref,
  normalizeEducationList,
  normalizeExperienceAndProjects,
  organizeSkillCategories,
  planTailoredOnePageLayout,
} from "./helpers.js";
import type { PdfTailoringRun } from "./types.js";

export interface ReactPdfPrimitives {
  Document: typeof Document;
  Page: typeof Page;
  View: typeof View;
  Text: typeof Text;
  Link: typeof Link;
  StyleSheet: typeof StyleSheet;
  Font?: typeof Font;
}

export interface TailoredResumePdfProps {
  run: PdfTailoringRun;
  forcedFitStep?: 0 | 1 | 2 | 3;
}

export function prepareTailoredResumeViewModel(
  run: PdfTailoringRun,
  forcedFitStep: 0 | 1 | 2 | 3 = 0
) {
  const rp = run?.resumeProfile || run?.resume_profile;
  const tr = run?.tailoredResume || run?.tailored_resume;
  const jd = run?.jdProfile || run?.jd_profile;
  const contact = rp?.contact || { name: "Candidate", email: "" };

  const fullName = cleanPdfText(contact.name) || "Candidate";
  const headline =
    cleanPdfText(jd?.jobTitle) || cleanPdfText(rp?.headline) || "";

  const contactParts: Array<{ display: string; href?: string }> = [];
  const emailItem = formatContactHref("email", contact.email || "");
  if (emailItem) contactParts.push(emailItem);
  const phoneItem = formatContactHref("phone", contact.phone || "");
  if (phoneItem) contactParts.push(phoneItem);
  const locationText = cleanPdfText(contact.location);
  if (locationText) contactParts.push({ display: locationText });
  const linkedinItem = formatContactHref("linkedin", contact.linkedin || "");
  if (linkedinItem) contactParts.push(linkedinItem);
  const githubItem = formatContactHref("github", contact.github || "");
  if (githubItem) contactParts.push(githubItem);

  const contactLineText = contactParts.map((c) => c.display).join(" | ");
  const rawSummary = cleanPdfText(tr?.tailoredSummary || rp?.summary);
  const education = normalizeEducationList(rp);
  const skillLines = organizeSkillCategories(rp, jd, tr?.tailoredSkills);
  const { experiences, projects } = normalizeExperienceAndProjects(run);
  const certifications = (rp?.certifications || []).map(cleanPdfText).filter(Boolean);
  const achievements = (rp?.achievements || []).map(cleanPdfText).filter(Boolean);
  const positions = (rp?.positionsOfResponsibility || []).map(cleanPdfText).filter(Boolean);

  const layout = planTailoredOnePageLayout(
    {
      hasHeadline: Boolean(headline),
      contactLineText,
      summaryText: rawSummary,
      education,
      skillLines,
      experiences,
      projects,
      certifications,
      achievements,
      positions,
    },
    forcedFitStep
  );

  return {
    fullName,
    headline,
    contactParts,
    education,
    skillLines,
    experiences,
    certifications,
    achievements,
    positions,
    layout,
  };
}

/**
 * Pure primitive-injected builder so both Client JSX and Node ESM dynamic
 * imports produce identical single-column ATS PDFs.
 */
export function buildTailoredResumeDocument(
  primitives: ReactPdfPrimitives,
  { run, forcedFitStep = 0 }: TailoredResumePdfProps
): React.ReactElement {
  const {
    Document: PdfDocument,
    Page: PdfPage,
    View: PdfView,
    Text: PdfText,
    Link: PdfLink,
    StyleSheet: PdfStyleSheet,
    Font: PdfFont,
  } = primitives;

  if (PdfFont) {
    ensurePdfFontsRegistered(PdfFont as unknown as Parameters<typeof ensurePdfFontsRegistered>[0]);
  }

  const vm = prepareTailoredResumeViewModel(run, forcedFitStep);
  const { layout } = vm;

  const styles = PdfStyleSheet.create({
    page: {
      flexDirection: "column",
      backgroundColor: "#FFFFFF",
      paddingTop: RESUME_MARGIN_TB_PT,
      paddingBottom: RESUME_MARGIN_TB_PT,
      paddingLeft: RESUME_MARGIN_LR_PT,
      paddingRight: RESUME_MARGIN_LR_PT,
      fontFamily: PDF_FONT_FAMILY,
      fontSize: layout.bodyFontSize,
      lineHeight: layout.lineHeight,
      color: "#111111",
    },
    header: {
      marginBottom: 2,
    },
    name: {
      fontSize: 20,
      fontWeight: "bold",
      color: ACCENT_NAVY,
      lineHeight: 1.15,
    },
    headline: {
      fontSize: 11,
      fontWeight: "normal",
      color: "#111111",
      marginTop: 2,
      lineHeight: 1.25,
    },
    contactLine: {
      fontSize: 9.5,
      color: "#111111",
      marginTop: 3,
      lineHeight: 1.3,
    },
    contactLink: {
      color: "#111111",
      textDecoration: "none",
    },
    sectionHeader: {
      marginTop: layout.sectionMarginTop,
      marginBottom: layout.ruleMarginBottom,
      borderBottomWidth: 0.75,
      borderBottomColor: ACCENT_NAVY,
      paddingBottom: 2,
    },
    sectionHeadingText: {
      fontSize: 10.5,
      fontWeight: "bold",
      letterSpacing: 0.5,
      color: "#111111",
      lineHeight: 1.2,
    },
    bodyText: {
      fontSize: layout.bodyFontSize,
      lineHeight: layout.lineHeight,
      color: "#111111",
    },
    skillRow: {
      fontSize: layout.bodyFontSize,
      lineHeight: layout.lineHeight,
      color: "#111111",
      marginBottom: 1.5,
    },
    entryRow: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "flex-start",
    },
    entryTitleLeft: {
      flex: 1,
      paddingRight: 10,
      fontSize: layout.bodyFontSize,
      lineHeight: layout.lineHeight,
      color: "#111111",
    },
    entryTitleBold: {
      flex: 1,
      paddingRight: 10,
      fontSize: layout.bodyFontSize,
      fontWeight: "bold",
      lineHeight: layout.lineHeight,
      color: "#111111",
    },
    entryDates: {
      flexShrink: 0,
      fontSize: layout.dateFontSize,
      color: "#111111",
      lineHeight: layout.lineHeight,
    },
    subLine: {
      fontSize: Math.max(9.5, layout.bodyFontSize - 0.5),
      lineHeight: layout.lineHeight,
      color: "#111111",
      marginTop: 1,
    },
    bulletRow: {
      flexDirection: "row",
      marginBottom: layout.bulletGap,
    },
    bulletGlyph: {
      width: 10,
      fontSize: layout.bodyFontSize,
      lineHeight: layout.lineHeight,
      color: "#111111",
    },
    bulletBody: {
      flex: 1,
      fontSize: layout.bodyFontSize,
      lineHeight: layout.lineHeight,
      color: "#111111",
    },
    linkInline: {
      color: ACCENT_NAVY,
      textDecoration: "underline",
    },
  });

  const SectionTitle = ({ title }: { title: string }) => (
    <PdfView style={styles.sectionHeader}>
      <PdfText style={styles.sectionHeadingText}>{title}</PdfText>
    </PdfView>
  );

  const BulletLine = ({ text, isLast }: { text: string; isLast?: boolean }) => (
    <PdfView
      wrap={false}
      style={isLast ? [styles.bulletRow, { marginBottom: 0 }] : styles.bulletRow}
    >
      <PdfText style={styles.bulletGlyph}>•</PdfText>
      <PdfText style={styles.bulletBody}>{text}</PdfText>
    </PdfView>
  );

  const ExperienceSection = () =>
    layout.experiences.length === 0 ? null : (
      <PdfView>
        <SectionTitle title="EXPERIENCE" />
        {layout.experiences.map((exp, idx) => {
          const isLastEntry = idx === layout.experiences.length - 1;
          const firstBullet = exp.bullets[0];
          const remainingBullets = exp.bullets.slice(1);
          const headerText = exp.title && exp.company ? `${exp.title}, ` : exp.title;
          return (
            <PdfView
              key={idx}
              style={{ marginBottom: isLastEntry ? 0 : layout.entryGap }}
            >
              <PdfView wrap={false}>
                <PdfView style={styles.entryRow}>
                  <PdfText style={styles.entryTitleLeft}>
                    <PdfText style={{ fontWeight: "bold" }}>{headerText}</PdfText>
                    {exp.company ? (
                      <PdfText style={{ fontStyle: "italic" }}>{exp.company}</PdfText>
                    ) : null}
                  </PdfText>
                  {exp.dates ? (
                    <PdfText style={styles.entryDates}>{exp.dates}</PdfText>
                  ) : null}
                </PdfView>
                {firstBullet ? (
                  <PdfView style={{ marginTop: 1.5 }}>
                    <BulletLine
                      text={firstBullet}
                      isLast={remainingBullets.length === 0}
                    />
                  </PdfView>
                ) : null}
              </PdfView>
              {remainingBullets.map((b, bIdx) => (
                <BulletLine
                  key={bIdx + 1}
                  text={b}
                  isLast={bIdx === remainingBullets.length - 1}
                />
              ))}
            </PdfView>
          );
        })}
      </PdfView>
    );

  const ProjectsSection = () =>
    layout.projects.length === 0 ? null : (
      <PdfView>
        <SectionTitle title="PROJECTS" />
        {layout.projects.map((proj, idx) => {
          const isLastEntry = idx === layout.projects.length - 1;
          const firstBullet = proj.bullets[0];
          const remainingBullets = proj.bullets.slice(1);
          const hasTechOrLink = proj.technologies.length > 0 || Boolean(proj.link);
          return (
            <PdfView
              key={idx}
              style={{ marginBottom: isLastEntry ? 0 : layout.entryGap }}
            >
              <PdfView wrap={false}>
                <PdfView style={styles.entryRow}>
                  <PdfText style={styles.entryTitleBold}>{proj.name}</PdfText>
                  {proj.dates ? (
                    <PdfText style={styles.entryDates}>{proj.dates}</PdfText>
                  ) : null}
                </PdfView>
                {hasTechOrLink ? (
                  <PdfText style={[styles.subLine, { marginBottom: firstBullet ? 1.5 : 0 }]}>
                    {proj.technologies.length > 0 ? (
                      <PdfText style={{ fontStyle: "italic" }}>
                        {`Tech: ${proj.technologies.join(", ")}`}
                      </PdfText>
                    ) : null}
                    {proj.technologies.length > 0 && proj.link ? (
                      <PdfText>{" | "}</PdfText>
                    ) : null}
                    {proj.link ? (
                      <PdfLink src={proj.link.url} style={styles.linkInline}>
                        {proj.link.label}
                      </PdfLink>
                    ) : null}
                  </PdfText>
                ) : null}
                {firstBullet ? (
                  <PdfView style={{ marginTop: hasTechOrLink ? 0 : 1.5 }}>
                    <BulletLine
                      text={firstBullet.text}
                      isLast={remainingBullets.length === 0}
                    />
                  </PdfView>
                ) : null}
              </PdfView>
              {remainingBullets.map((b, bIdx) => (
                <BulletLine
                  key={bIdx + 1}
                  text={b.text}
                  isLast={bIdx === remainingBullets.length - 1}
                />
              ))}
            </PdfView>
          );
        })}
      </PdfView>
    );

  const OptionalListSection = ({ title, items }: { title: string; items: string[] }) =>
    items.length === 0 ? null : (
      <PdfView>
        <SectionTitle title={title} />
        {items.map((item, idx) => (
          <BulletLine
            key={idx}
            text={item}
            isLast={idx === items.length - 1}
          />
        ))}
      </PdfView>
    );

  const hasWorkExperience = layout.experiences.length > 0;

  return (
    <PdfDocument
      title={`${vm.fullName} - Resume`}
      author={vm.fullName}
      subject={vm.headline || "Tailored Resume"}
      creator="Job Search Copilot"
      producer="Job Search Copilot"
    >
      <PdfPage size="A4" style={styles.page}>
        {/* 1. HEADER */}
        <PdfView style={styles.header}>
          <PdfText style={styles.name}>{vm.fullName}</PdfText>
          {vm.headline ? (
            <PdfText style={styles.headline}>{vm.headline}</PdfText>
          ) : null}
          {vm.contactParts.length > 0 ? (
            <PdfText style={styles.contactLine}>
              {vm.contactParts.map((part, idx) => (
                <React.Fragment key={idx}>
                  {idx > 0 ? <PdfText>{" | "}</PdfText> : null}
                  {part.href ? (
                    <PdfLink src={part.href} style={styles.contactLink}>
                      {part.display}
                    </PdfLink>
                  ) : (
                    <PdfText>{part.display}</PdfText>
                  )}
                </React.Fragment>
              ))}
            </PdfText>
          ) : null}
        </PdfView>

        {/* 2. PROFESSIONAL SUMMARY */}
        {layout.summaryText ? (
          <PdfView>
            <SectionTitle title="PROFESSIONAL SUMMARY" />
            <PdfText style={styles.bodyText}>{layout.summaryText}</PdfText>
          </PdfView>
        ) : null}

        {/* 3. EDUCATION */}
        {vm.education.length > 0 ? (
          <PdfView>
            <SectionTitle title="EDUCATION" />
            {vm.education.map((edu, idx) => (
              <PdfView
                key={idx}
                wrap={false}
                style={{
                  marginBottom:
                    idx < vm.education.length - 1 ? Math.max(2, layout.entryGap * 0.7) : 0,
                }}
              >
                <PdfView style={styles.entryRow}>
                  <PdfText style={styles.entryTitleLeft}>
                    <PdfText style={{ fontWeight: "bold" }}>{edu.degreeLine}</PdfText>
                    {edu.institution ? (
                      <PdfText style={{ fontStyle: "italic" }}>{`, ${edu.institution}`}</PdfText>
                    ) : null}
                    {edu.link ? (
                      <PdfText>
                        {" | "}
                        <PdfLink src={edu.link.url} style={styles.linkInline}>
                          {edu.link.label}
                        </PdfLink>
                      </PdfText>
                    ) : null}
                  </PdfText>
                  {edu.dates ? (
                    <PdfText style={styles.entryDates}>{edu.dates}</PdfText>
                  ) : null}
                </PdfView>
                {edu.location || edu.gpa ? (
                  <PdfText style={styles.subLine}>
                    {[
                      edu.location,
                      edu.gpa
                        ? /^\s*(?:c?gpa|grade)\b/i.test(edu.gpa)
                          ? edu.gpa
                          : `CGPA: ${edu.gpa}`
                        : "",
                    ]
                      .filter(Boolean)
                      .join(" | ")}
                  </PdfText>
                ) : null}
                {edu.details ? (
                  <PdfText style={styles.subLine}>{edu.details}</PdfText>
                ) : null}
              </PdfView>
            ))}
          </PdfView>
        ) : null}

        {/* 4. SKILLS */}
        {vm.skillLines.length > 0 ? (
          <PdfView>
            <SectionTitle title="SKILLS" />
            {vm.skillLines.map((sk, idx) => (
              <PdfText
                key={idx}
                style={
                  idx === vm.skillLines.length - 1
                    ? [styles.skillRow, { marginBottom: 0 }]
                    : styles.skillRow
                }
              >
                <PdfText style={{ fontWeight: "bold" }}>{`${sk.category}: `}</PdfText>
                <PdfText>{sk.items.join(", ")}</PdfText>
              </PdfText>
            ))}
          </PdfView>
        ) : null}

        {/* 5. EXPERIENCE / PROJECTS (Work experience first if present) */}
        {hasWorkExperience ? (
          <>
            <ExperienceSection />
            <ProjectsSection />
          </>
        ) : (
          <ProjectsSection />
        )}

        {/* 6. OPTIONAL SECTIONS (only if present in data) */}
        <OptionalListSection title="CERTIFICATIONS" items={layout.certifications} />
        <OptionalListSection title="ACHIEVEMENTS" items={layout.achievements} />
        <OptionalListSection
          title="POSITIONS OF RESPONSIBILITY"
          items={layout.positions}
        />
      </PdfPage>
    </PdfDocument>
  );
}

// Export pure type/primitive-injected builder with zero top-level runtime import of @react-pdf/renderer.
