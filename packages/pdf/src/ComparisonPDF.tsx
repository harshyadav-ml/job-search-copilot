import React from "react";
import type {
  Document,
  Font,
  Page,
  Path,
  StyleSheet,
  Svg,
  Text,
  View,
} from "@react-pdf/renderer";
import { ensurePdfFontsRegistered, PDF_FONT_FAMILY } from "./fonts.js";
import {
  A4_HEIGHT_PT,
  ACCENT_NAVY,
  COMPARISON_MARGIN_PT,
  buildGapEvidenceDisplay,
  cleanPdfText,
  computeWordDiff,
  extractKeywordBreakdown,
  formatDisplayDate,
  normalizeConfidenceLabel,
  organizeSkillCategories,
  resolveDecisionLabel,
  resolveFinalBulletText,
} from "./helpers.js";
import type { PdfTailoringRun } from "./types.js";

export interface ComparisonPdfPrimitives {
  Document: typeof Document;
  Page: typeof Page;
  View: typeof View;
  Text: typeof Text;
  Svg?: typeof Svg;
  Path?: typeof Path;
  StyleSheet: typeof StyleSheet;
  Font?: typeof Font;
}

export interface ComparisonPdfProps {
  run: PdfTailoringRun;
}

const PALETTE = {
  navy: ACCENT_NAVY,
  headerBg: "#F1F3F5",
  border: "#D0D5DD",
  highlight: "#FFF3BF",
  riskText: "#B42318",
  safeText: "#067647",
  muted: "#667085",
  zebra: "#F8FAFC",
  text: "#111111",
};

export function buildComparisonDocument(
  primitives: ComparisonPdfPrimitives,
  { run }: ComparisonPdfProps
): React.ReactElement {
  const {
    Document: PdfDocument,
    Page: PdfPage,
    View: PdfView,
    Text: PdfText,
    Svg: PdfSvg,
    Path: PdfPath,
    StyleSheet: PdfStyleSheet,
    Font: PdfFont,
  } = primitives;

  if (PdfFont) {
    ensurePdfFontsRegistered(PdfFont as unknown as Parameters<typeof ensurePdfFontsRegistered>[0]);
  }

  const rp = run?.resumeProfile || run?.resume_profile;
  const tr = run?.tailoredResume || run?.tailored_resume;
  const jd = run?.jdProfile || run?.jd_profile;
  const origScoreObj = run?.originalScore || run?.original_score;
  const tailScoreObj = run?.tailoredScore || run?.tailored_score;

  const fullName = cleanPdfText(rp?.contact?.name) || "Candidate";
  const jobTitle = cleanPdfText(jd?.jobTitle) || "Target Role";
  const company = cleanPdfText(jd?.company) || "Company";
  const dateGenerated = formatDisplayDate(run?.createdAt);

  const origScore = Math.round(origScoreObj?.overallScore ?? 0);
  const tailScore = Math.round(tailScoreObj?.overallScore ?? origScore);
  const delta = tailScore - origScore;

  const origSummary = cleanPdfText(rp?.summary) || "No original summary provided.";
  const tailSummary = cleanPdfText(tr?.tailoredSummary) || origSummary;
  const summaryUnchanged = origSummary === tailSummary;
  const summaryDiff = computeWordDiff(origSummary, tailSummary);

  const origSkillLines = organizeSkillCategories(
    { ...rp, contact: rp?.contact || { name: fullName, email: "" } },
    undefined,
    rp?.skills
  );
  const tailSkillLines = organizeSkillCategories(rp, jd, tr?.tailoredSkills);
  const formatSkillsBlock = (lines: typeof origSkillLines, fallbackList?: string[]) =>
    lines.length > 0
      ? lines.map((l) => `${l.category}: ${l.items.join(", ")}`).join("\n")
      : (fallbackList || []).map(cleanPdfText).filter(Boolean).join(", ") || "None listed";

  const origSkillsText = formatSkillsBlock(origSkillLines, rp?.skills);
  const tailSkillsText = formatSkillsBlock(tailSkillLines, tr?.tailoredSkills);
  const skillsUnchanged = origSkillsText === tailSkillsText;

  const bulletRows: Array<{
    index: number;
    sectionLabel: string;
    original: string;
    tailored: string;
    changed: boolean;
    whyChanged: string;
    confidence: "High" | "Medium" | "Low";
    riskFlag: string;
    decision: "Accepted" | "Edited" | "Reverted" | null;
  }> = [];

  for (const exp of tr?.tailoredExperience || []) {
    for (const b of exp.bullets || []) {
      const orig = cleanPdfText(b.original);
      const finalTxt = resolveFinalBulletText(b);
      const changed = Boolean(orig && finalTxt && orig !== finalTxt);
      const decision = resolveDecisionLabel(b);
      const isReverted = decision === "Reverted";
      bulletRows.push({
        index: bulletRows.length + 1,
        sectionLabel: cleanPdfText(exp.company),
        original: orig,
        tailored: finalTxt,
        changed,
        whyChanged: isReverted && !changed
          ? "Reverted to original text by user."
          : cleanPdfText(b.changeReason) || (changed ? "Aligned phrasing with JD requirements." : "Kept original phrasing."),
        confidence: normalizeConfidenceLabel(b.confidence),
        riskFlag: isReverted ? "" : cleanPdfText(b.riskFlag),
        decision,
      });
    }
  }

  const gapRows = (run?.gaps || []).map(buildGapEvidenceDisplay);
  const keywordBreakdown = extractKeywordBreakdown(run);

  const styles = PdfStyleSheet.create({
    page: {
      paddingTop: COMPARISON_MARGIN_PT,
      paddingLeft: COMPARISON_MARGIN_PT,
      paddingRight: COMPARISON_MARGIN_PT,
      paddingBottom: 46,
      fontFamily: PDF_FONT_FAMILY,
      fontSize: 9.5,
      lineHeight: 1.28,
      color: PALETTE.text,
      backgroundColor: "#FFFFFF",
    },
    coverBand: {
      backgroundColor: PALETTE.navy,
      padding: 11,
      marginBottom: 8,
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
    },
    coverLeft: {
      flex: 1,
      paddingRight: 12,
    },
    coverTitle: {
      fontSize: 18,
      fontWeight: "bold",
      color: "#FFFFFF",
      lineHeight: 1.15,
    },
    coverSubtitle: {
      fontSize: 11,
      color: "#FFFFFF",
      lineHeight: 1.25,
      marginTop: 4,
    },
    coverDate: {
      fontSize: 9,
      color: "#E2E8F0",
      lineHeight: 1.25,
      marginTop: 2,
    },
    scoreCard: {
      backgroundColor: "#162B47",
      paddingTop: 8,
      paddingBottom: 8,
      paddingLeft: 12,
      paddingRight: 12,
      alignItems: "flex-end",
      minWidth: 165,
      gap: 3,
    },
    scoreLabelTop: {
      fontSize: 9,
      lineHeight: 1.2,
      color: "#CBD5E1",
    },
    scoreNumbers: {
      fontSize: 18,
      fontWeight: "bold",
      lineHeight: 1.15,
      color: "#FFFFFF",
    },
    scoreMeta: {
      fontSize: 9,
      lineHeight: 1.2,
      color: "#E2E8F0",
    },
    legendBox: {
      borderWidth: 0.5,
      borderColor: PALETTE.border,
      backgroundColor: PALETTE.zebra,
      padding: 6,
      marginBottom: 8,
    },
    legendTitle: {
      fontSize: 9.5,
      fontWeight: "bold",
      color: PALETTE.navy,
      marginBottom: 4,
    },
    legendRow: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 10,
      fontSize: 9,
      lineHeight: 1.35,
    },
    sectionHeading: {
      fontSize: 10.5,
      fontWeight: "bold",
      color: PALETTE.navy,
      marginTop: 9,
      marginBottom: 4,
      borderBottomWidth: 0.75,
      borderBottomColor: PALETTE.navy,
      paddingBottom: 2,
    },
    table: {
      borderWidth: 0.5,
      borderColor: PALETTE.border,
    },
    tableHeaderRow: {
      flexDirection: "row",
      backgroundColor: PALETTE.headerBg,
      borderBottomWidth: 0.75,
      borderBottomColor: PALETTE.border,
    },
    tableRow: {
      flexDirection: "row",
      borderBottomWidth: 0.5,
      borderBottomColor: PALETTE.border,
    },
    tableHeaderCell: {
      padding: 4,
      fontSize: 9.5,
      fontWeight: "bold",
      color: PALETTE.text,
    },
    tableCell: {
      padding: 4,
      fontSize: 9,
      lineHeight: 1.28,
      color: PALETTE.text,
    },
    cellBorderRight: {
      borderRightWidth: 0.5,
      borderRightColor: PALETTE.border,
    },
    highlightSpan: {
      backgroundColor: PALETTE.highlight,
      fontWeight: "bold",
    },
    mutedText: {
      color: PALETTE.muted,
      fontSize: 9,
    },
    riskRow: {
      flexDirection: "row",
      alignItems: "flex-start",
      marginTop: 3,
      gap: 4,
    },
    riskText: {
      fontSize: 9,
      color: PALETTE.riskText,
      fontWeight: "bold",
      flex: 1,
    },
    footerRule: {
      position: "absolute",
      top: A4_HEIGHT_PT - 34,
      left: COMPARISON_MARGIN_PT,
      right: COMPARISON_MARGIN_PT,
      height: 0.5,
      backgroundColor: PALETTE.border,
    },
    footerLeft: {
      position: "absolute",
      top: A4_HEIGHT_PT - 29,
      left: COMPARISON_MARGIN_PT,
      fontSize: 9,
      color: PALETTE.muted,
    },
    footerRight: {
      position: "absolute",
      top: A4_HEIGHT_PT - 29,
      right: COMPARISON_MARGIN_PT,
      fontSize: 9,
      color: PALETTE.muted,
      textAlign: "right",
    },
  });

  const renderDiffText = (segments: ReturnType<typeof computeWordDiff>) => (
    <PdfText style={{ fontSize: 9, lineHeight: 1.32 }}>
      {segments.map((seg, i) =>
        seg.changed ? (
          <PdfText key={i} style={styles.highlightSpan}>
            {seg.text}
          </PdfText>
        ) : (
          <PdfText key={i}>{seg.text}</PdfText>
        )
      )}
    </PdfText>
  );

  return (
    <PdfDocument
      title={`${fullName} - Resume Comparison`}
      author={fullName}
      subject={`Resume Comparison: ${jobTitle} at ${company}`}
      creator="Job Search Copilot"
      producer="Job Search Copilot"
    >
      <PdfPage size="A4" style={styles.page}>
        {/* Every-page fixed footer elements rendered cleanly on each page */}
        <PdfView fixed style={styles.footerRule} />
        <PdfText
          fixed
          style={styles.footerLeft}
          render={() => "Review copy. Not for submission."}
        />
        <PdfText
          fixed
          style={styles.footerRight}
          render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`}
        />

        {/* 1. COVER BLOCK (Page 1 only — not fixed) */}
        <PdfView style={styles.coverBand}>
          <PdfView style={styles.coverLeft}>
            <PdfText style={styles.coverTitle}>Resume Comparison</PdfText>
            <PdfText style={styles.coverSubtitle}>
              {jobTitle} — {company}
            </PdfText>
            <PdfText style={styles.coverDate}>
              Candidate: {fullName} | Generated: {dateGenerated}
            </PdfText>
          </PdfView>
          <PdfView style={styles.scoreCard}>
            <PdfText style={styles.scoreLabelTop}>Match Score (Original → Tailored)</PdfText>
            <PdfText style={styles.scoreNumbers}>
              {origScore} → {tailScore}
            </PdfText>
            <PdfText style={styles.scoreMeta}>
              {delta >= 0 ? `+${delta}` : `${delta}`} pts | Estimate (±10)
            </PdfText>
          </PdfView>
        </PdfView>

        {/* Legend */}
        <PdfView style={styles.legendBox}>
          <PdfText style={styles.legendTitle}>LEGEND &amp; REVIEW GUIDE</PdfText>
          <PdfText style={styles.legendRow}>
            <PdfText style={styles.highlightSpan}> Changed words </PdfText>
            <PdfText> Highlight + bold in Tailored column   |   </PdfText>
            <PdfText style={{ color: PALETTE.muted, fontWeight: "bold" }}>Unchanged</PdfText>
            <PdfText> Exact original wording kept   |   </PdfText>
            <PdfText style={{ fontWeight: "bold" }}>Confidence:</PdfText>
            <PdfText> High / Medium / Low   |   </PdfText>
            <PdfText style={{ color: PALETTE.riskText, fontWeight: "bold" }}>[!] Verify:</PdfText>
            <PdfText> Claim check required before submission   |   </PdfText>
            <PdfText style={{ color: PALETTE.safeText, fontWeight: "bold" }}>Yes — Safe</PdfText>
            <PdfText> vs </PdfText>
            <PdfText style={{ color: PALETTE.riskText, fontWeight: "bold" }}>No — Do not add unless true</PdfText>
          </PdfText>
        </PdfView>

        {/* 2. SUMMARY AND SKILLS */}
        <PdfText style={[styles.sectionHeading, { marginTop: 2 }]}>
          SUMMARY &amp; SKILLS COMPARISON
        </PdfText>
        <PdfView style={styles.table}>
          <PdfView style={styles.tableHeaderRow} wrap={false}>
            <PdfView style={[styles.tableHeaderCell, styles.cellBorderRight, { width: "50%" }]}>
              <PdfText>Original</PdfText>
            </PdfView>
            <PdfView style={[styles.tableHeaderCell, { width: "50%" }]}>
              <PdfText>Tailored</PdfText>
            </PdfView>
          </PdfView>

          <PdfView style={styles.tableRow} wrap={false}>
            <PdfView style={[styles.tableCell, styles.cellBorderRight, { width: "50%" }]}>
              <PdfText style={{ fontWeight: "bold", marginBottom: 2 }}>Summary</PdfText>
              <PdfText style={{ color: "#344054" }}>{origSummary}</PdfText>
            </PdfView>
            <PdfView style={[styles.tableCell, { width: "50%" }]}>
              <PdfText style={{ fontWeight: "bold", marginBottom: 2 }}>
                Summary{" "}
                <PdfText style={styles.mutedText}>
                  ({summaryUnchanged ? "Unchanged" : "Changed"})
                </PdfText>
              </PdfText>
              {summaryUnchanged ? (
                <PdfText style={styles.mutedText}>{tailSummary}</PdfText>
              ) : (
                renderDiffText(summaryDiff)
              )}
            </PdfView>
          </PdfView>

          <PdfView style={[styles.tableRow, { borderBottomWidth: 0 }]} wrap={false}>
            <PdfView style={[styles.tableCell, styles.cellBorderRight, { width: "50%" }]}>
              <PdfText style={{ fontWeight: "bold", marginBottom: 2 }}>Skills</PdfText>
              <PdfText style={{ color: "#344054" }}>{origSkillsText}</PdfText>
            </PdfView>
            <PdfView style={[styles.tableCell, { width: "50%" }]}>
              <PdfText style={{ fontWeight: "bold", marginBottom: 2 }}>
                Skills{" "}
                <PdfText style={styles.mutedText}>
                  ({skillsUnchanged ? "Unchanged" : "Reordered by JD"})
                </PdfText>
              </PdfText>
              <PdfText style={skillsUnchanged ? styles.mutedText : {}}>
                {tailSkillsText}
              </PdfText>
            </PdfView>
          </PdfView>
        </PdfView>

        {/* 3. EXPERIENCE / PROJECTS BULLETS (6% | 32% | 38% | 24%) */}
        <PdfText style={styles.sectionHeading}>
          EXPERIENCE &amp; PROJECTS BULLET COMPARISON
        </PdfText>
        <PdfView style={styles.table}>
          <PdfView style={styles.tableHeaderRow} wrap={false}>
            <PdfView style={[styles.tableHeaderCell, styles.cellBorderRight, { width: "6%" }]}>
              <PdfText>#</PdfText>
            </PdfView>
            <PdfView style={[styles.tableHeaderCell, styles.cellBorderRight, { width: "32%" }]}>
              <PdfText>Original</PdfText>
            </PdfView>
            <PdfView style={[styles.tableHeaderCell, styles.cellBorderRight, { width: "38%" }]}>
              <PdfText>Tailored</PdfText>
            </PdfView>
            <PdfView style={[styles.tableHeaderCell, { width: "24%" }]}>
              <PdfText>Why changed</PdfText>
            </PdfView>
          </PdfView>

          {bulletRows.length === 0 ? (
            <PdfView style={[styles.tableRow, { borderBottomWidth: 0 }]} wrap={false}>
              <PdfView style={[styles.tableCell, { width: "100%" }]}>
                <PdfText style={styles.mutedText}>No bullet revisions recorded for this run.</PdfText>
              </PdfView>
            </PdfView>
          ) : (
            bulletRows.map((row, idx) => {
              const isLast = idx === bulletRows.length - 1;
              const diffSegments = computeWordDiff(row.original, row.tailored);
              return (
                <PdfView
                  key={row.index}
                  wrap={false}
                  style={[
                    styles.tableRow,
                    idx % 2 === 1 ? { backgroundColor: PALETTE.zebra } : {},
                    isLast ? { borderBottomWidth: 0 } : {},
                  ]}
                >
                  <PdfView style={[styles.tableCell, styles.cellBorderRight, { width: "6%" }]}>
                    <PdfText style={{ fontWeight: "bold" }}>{row.index}</PdfText>
                  </PdfView>
                  <PdfView style={[styles.tableCell, styles.cellBorderRight, { width: "32%" }]}>
                    {row.sectionLabel ? (
                      <PdfText style={[styles.mutedText, { fontWeight: "bold", marginBottom: 2 }]}>
                        {row.sectionLabel}
                      </PdfText>
                    ) : null}
                    <PdfText style={{ color: "#344054" }}>{row.original}</PdfText>
                  </PdfView>
                  <PdfView style={[styles.tableCell, styles.cellBorderRight, { width: "38%" }]}>
                    {row.changed ? (
                      <>
                        {renderDiffText(diffSegments)}
                      </>
                    ) : (
                      <>
                        <PdfText style={{ fontSize: 9, color: PALETTE.muted, fontWeight: "bold" }}>
                          Unchanged
                        </PdfText>
                        <PdfText style={[styles.mutedText, { marginTop: 1 }]}>
                          {row.tailored}
                        </PdfText>
                      </>
                    )}
                    <PdfText style={{ fontSize: 9, color: PALETTE.muted, marginTop: 3 }}>
                      {`Confidence: ${row.confidence}`}
                      {row.decision ? `  |  Decision: ${row.decision}` : ""}
                    </PdfText>
                    {row.riskFlag ? (
                      <PdfView style={styles.riskRow}>
                        {PdfSvg && PdfPath ? (
                          <PdfSvg width={9} height={9} viewBox="0 0 12 12">
                            <PdfPath
                              d="M6 1L11.2 10.5H0.8L6 1Z"
                              fill="#FEF2F2"
                              stroke={PALETTE.riskText}
                              strokeWidth={1.1}
                            />
                            <PdfPath
                              d="M6 4.2V7.2M6 8.8V9.2"
                              stroke={PALETTE.riskText}
                              strokeWidth={1.1}
                            />
                          </PdfSvg>
                        ) : null}
                        <PdfText style={styles.riskText}>
                          {`Verify: ${row.riskFlag.replace(/^verify:\s*/i, "")}`}
                        </PdfText>
                      </PdfView>
                    ) : null}
                  </PdfView>
                  <PdfView style={[styles.tableCell, { width: "24%" }]}>
                    <PdfText>{row.whyChanged}</PdfText>
                  </PdfView>
                </PdfView>
              );
            })
          )}
        </PdfView>

        {/* 4. GAP ANALYSIS TABLE */}
        <PdfText style={styles.sectionHeading}>GAP ANALYSIS</PdfText>
        <PdfView style={styles.table}>
          <PdfView style={styles.tableHeaderRow} wrap={false}>
            <PdfView style={[styles.tableHeaderCell, styles.cellBorderRight, { width: "21%" }]}>
              <PdfText>Skill / Requirement</PdfText>
            </PdfView>
            <PdfView style={[styles.tableHeaderCell, styles.cellBorderRight, { width: "12%" }]}>
              <PdfText>Importance</PdfText>
            </PdfView>
            <PdfView style={[styles.tableHeaderCell, styles.cellBorderRight, { width: "24%" }]}>
              <PdfText>JD Evidence</PdfText>
            </PdfView>
            <PdfView style={[styles.tableHeaderCell, styles.cellBorderRight, { width: "22%" }]}>
              <PdfText>Your Resume Evidence</PdfText>
            </PdfView>
            <PdfView style={[styles.tableHeaderCell, { width: "21%" }]}>
              <PdfText>Safe to add?</PdfText>
            </PdfView>
          </PdfView>

          {gapRows.length === 0 ? (
            <PdfView style={[styles.tableRow, { borderBottomWidth: 0 }]} wrap={false}>
              <PdfView style={[styles.tableCell, { width: "100%" }]}>
                <PdfText style={styles.mutedText}>No gaps identified for this job description.</PdfText>
              </PdfView>
            </PdfView>
          ) : (
            gapRows.map((g, idx) => (
              <PdfView
                key={idx}
                wrap={false}
                style={[
                  styles.tableRow,
                  idx % 2 === 1 ? { backgroundColor: PALETTE.zebra } : {},
                  idx === gapRows.length - 1 ? { borderBottomWidth: 0 } : {},
                ]}
              >
                <PdfView style={[styles.tableCell, styles.cellBorderRight, { width: "21%" }]}>
                  <PdfText style={{ fontWeight: "bold" }}>{g.skill}</PdfText>
                </PdfView>
                <PdfView style={[styles.tableCell, styles.cellBorderRight, { width: "12%" }]}>
                  <PdfText>{g.importance}</PdfText>
                </PdfView>
                <PdfView style={[styles.tableCell, styles.cellBorderRight, { width: "24%" }]}>
                  <PdfText>{g.jdEvidence}</PdfText>
                </PdfView>
                <PdfView style={[styles.tableCell, styles.cellBorderRight, { width: "22%" }]}>
                  <PdfText>{g.resumeEvidence}</PdfText>
                </PdfView>
                <PdfView style={[styles.tableCell, { width: "21%" }]}>
                  <PdfText
                    style={{
                      fontWeight: "bold",
                      color: g.safe ? PALETTE.safeText : PALETTE.riskText,
                    }}
                  >
                    {g.safeLabel}
                  </PdfText>
                </PdfView>
              </PdfView>
            ))
          )}
        </PdfView>

        {/* 5. KEYWORDS (keep heading + table together) */}
        <PdfView wrap={false}>
          <PdfText style={styles.sectionHeading}>KEYWORDS COVERAGE</PdfText>
          <PdfView style={styles.table}>
            <PdfView style={styles.tableRow}>
              <PdfView style={[styles.tableCell, styles.cellBorderRight, { width: "24%", backgroundColor: PALETTE.headerBg }]}>
                <PdfText style={{ fontWeight: "bold" }}>Matched</PdfText>
              </PdfView>
              <PdfView style={[styles.tableCell, { width: "76%" }]}>
                <PdfText>
                  {keywordBreakdown.matched.length > 0
                    ? keywordBreakdown.matched.join(", ")
                    : "None detected"}
                </PdfText>
              </PdfView>
            </PdfView>
            <PdfView style={styles.tableRow}>
              <PdfView style={[styles.tableCell, styles.cellBorderRight, { width: "24%", backgroundColor: PALETTE.headerBg }]}>
                <PdfText style={{ fontWeight: "bold" }}>Added by tailoring</PdfText>
              </PdfView>
              <PdfView style={[styles.tableCell, { width: "76%" }]}>
                <PdfText>
                  {keywordBreakdown.addedByTailoring.length > 0
                    ? keywordBreakdown.addedByTailoring.join(", ")
                    : "None"}
                </PdfText>
              </PdfView>
            </PdfView>
            <PdfView style={[styles.tableRow, { borderBottomWidth: 0 }]}>
              <PdfView style={[styles.tableCell, styles.cellBorderRight, { width: "24%", backgroundColor: PALETTE.headerBg }]}>
                <PdfText style={{ fontWeight: "bold", color: PALETTE.riskText }}>Still missing</PdfText>
              </PdfView>
              <PdfView style={[styles.tableCell, { width: "76%" }]}>
                <PdfText>
                  {keywordBreakdown.stillMissing.length > 0
                    ? keywordBreakdown.stillMissing.join(", ")
                    : "None"}
                </PdfText>
              </PdfView>
            </PdfView>
          </PdfView>
        </PdfView>

        {/* Summary bottom spacer without duplicating footer */}
      </PdfPage>
    </PdfDocument>
  );
}

// Export pure type/primitive-injected builder with zero top-level runtime import of @react-pdf/renderer.
