import React from "react";
import {
  Document,
  Font,
  Link,
  Page,
  Path,
  StyleSheet,
  Svg,
  Text,
  View,
} from "@react-pdf/renderer";
import {
  buildTailoredResumeDocument,
  type TailoredResumePdfProps,
} from "./TailoredResumePDF.js";
import {
  buildComparisonDocument,
  type ComparisonPdfProps,
} from "./ComparisonPDF.js";

export function TailoredResumePDF(props: TailoredResumePdfProps) {
  return buildTailoredResumeDocument(
    { Document, Page, View, Text, Link, StyleSheet, Font },
    props
  );
}

export function ComparisonPDF(props: ComparisonPdfProps) {
  return buildComparisonDocument(
    { Document, Page, View, Text, Svg, Path, StyleSheet, Font },
    props
  );
}
