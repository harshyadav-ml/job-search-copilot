import React from "react";
import { Document, Page, Text, View, StyleSheet } from "@react-pdf/renderer";
import { TailoringRun } from "@/types";

const styles = StyleSheet.create({
  page: { padding: 30, fontFamily: "Helvetica" },
  header: { marginBottom: 15, borderBottom: "1pt solid #000", paddingBottom: 10 },
  title: { fontSize: 16, fontWeight: "bold", marginBottom: 4 },
  subtitle: { fontSize: 10, color: "#444" },
  scoreLine: { fontSize: 12, marginTop: 5, color: "#16a34a", fontWeight: "bold" },
  row: { flexDirection: "row", marginBottom: 10 },
  column: { flex: 1, paddingRight: 5 },
  colHeader: { fontSize: 11, fontWeight: "bold", marginBottom: 8, textDecoration: "underline" },
  bulletPair: { flexDirection: "row", marginBottom: 8, borderBottom: "0.5pt solid #eee", paddingBottom: 5 },
  cellLeft: { flex: 1, fontSize: 9, lineHeight: 1.3, paddingRight: 5, color: "#444" },
  cellRight: { flex: 1, fontSize: 9, lineHeight: 1.3, paddingLeft: 5 },
  changedBox: { backgroundColor: "#f0fdf4", padding: 3, borderRadius: 2 },
  changedTag: { fontSize: 7, color: "#16a34a", fontWeight: "bold", marginBottom: 2 },
  gapsSection: { marginTop: 20, borderTop: "1pt solid #ccc", paddingTop: 10 },
  gapTitle: { fontSize: 12, fontWeight: "bold", marginBottom: 5 },
  gapItem: { fontSize: 9, marginBottom: 3, lineHeight: 1.3 },
  disclaimer: { marginTop: 20, fontSize: 8, color: "#666", fontStyle: "italic", textAlign: "center" }
});

export default function ComparisonPDF({ run }: { run: TailoringRun }) {
  const { jdProfile, tailoredResume, originalScore, tailoredScore, gaps } = run || ({} as Partial<TailoringRun>);

  const bulletPairs: { original: string; tailored: string; changed: boolean }[] = [];
  (tailoredResume?.tailoredExperience || []).forEach((exp) => {
    (exp.bullets || []).forEach((b) => {
      const orig = b.original || "";
      const isReverted = b.confirmed === false;
      const finalTailored = isReverted ? orig : (b.tailored || orig);
      const changed = finalTailored.trim() !== orig.trim();
      bulletPairs.push({
        original: orig,
        tailored: finalTailored,
        changed,
      });
    });
  });

  const delta = (tailoredScore?.overallScore ?? 0) - (originalScore?.overallScore ?? 0);
  const visibleGaps = (gaps || []).filter((g) => g.importance === "high" || g.importance === "medium").slice(0, 8);

  return (
    <Document>
      <Page size="A4" style={styles.page}>
        {/* Header */}
        <View style={styles.header}>
          <Text style={styles.title}>THE CLOSER — RESUME COMPARISON REPORT</Text>
          <Text style={styles.subtitle}>
            Role: {jdProfile?.jobTitle || "Target Role"} at {jdProfile?.company || "Company"}
          </Text>
          <Text style={[styles.scoreLine, delta < 0 ? { color: "#dc2626" } : {}]}>
            Score: {originalScore?.overallScore ?? 0}% → {tailoredScore?.overallScore ?? 0}% ({delta >= 0 ? `+${delta}` : `${delta}`}%)
            {delta < 0 ? " — Tailoring did not improve match score" : ""}
          </Text>
        </View>

        {/* Bullets Comparison */}
        <View style={styles.row}>
          <View style={styles.column}>
            <Text style={styles.colHeader}>ORIGINAL RESUME</Text>
          </View>
          <View style={styles.column}>
            <Text style={styles.colHeader}>TAILORED RESUME</Text>
          </View>
        </View>

        {bulletPairs.map((pair, idx) => (
          <View key={idx} style={styles.bulletPair} wrap={false}>
            <Text style={styles.cellLeft}>• {pair.original}</Text>
            <View style={styles.cellRight}>
              {pair.changed ? (
                <View style={styles.changedBox}>
                  <Text style={styles.changedTag}>★ CHANGED</Text>
                  <Text>• {pair.tailored}</Text>
                </View>
              ) : (
                <Text>• {pair.tailored}</Text>
              )}
            </View>
          </View>
        ))}

        {/* Gaps (omitted completely if empty per edge-cases §3.2) */}
        {visibleGaps.length > 0 && (
          <View style={styles.gapsSection} wrap={false}>
            <Text style={styles.gapTitle}>SKILL &amp; EXPERIENCE GAPS (Not Fabricated)</Text>
            {visibleGaps.map((gap, idx) => (
              <Text key={idx} style={styles.gapItem}>
                • {gap.name} ({gap.importance.toUpperCase()}): {gap.suggestedAction}
              </Text>
            ))}
          </View>
        )}

        {/* Disclaimer */}
        <Text style={styles.disclaimer}>
          DISCLAIMER: Verify all content before use. This tool never fabricates unverified claims, skills, employers, or metrics.
        </Text>
      </Page>
    </Document>
  );
}
