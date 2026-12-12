import { z } from "zod";
import { PROFILE_ID_REGEX } from "./common.js";

export const CandidateSchema = z.object({
  name: z.string(),
  email: z.string().email(),
  portfolio_url: z.string().nullable().optional(),
  linkedin_url: z.string().nullable().optional(),
});

export const ContactInfoSchema = z.object({
  name: z.string().default(""),
  email: z.string().default(""),
  phone: z.string().optional().default(""),
  location: z.string().optional().default(""),
  linkedin: z.string().optional().default(""),
  github: z.string().optional().default(""),
});

export const ExperienceEntrySchema = z.object({
  company: z.string().default(""),
  title: z.string().default(""),
  startDate: z.string().default(""),
  endDate: z.string().default(""),
  bullets: z.array(z.string()).default([]),
});

export const ProjectEntrySchema = z.object({
  name: z.string(),
  description: z.string(),
  dates: z.string().optional(),
  url: z.string().optional(),
  bullets: z.array(z.string()).default([]),
  technologies: z.array(z.string()).default([]),
});

export const EducationEntrySchema = z.object({
  institution: z.string(),
  degree: z.string(),
  field: z.string(),
  graduationDate: z.string(),
  location: z.string().optional(),
  gpa: z.string().optional().default(""),
  details: z.string().optional(),
  url: z.string().optional(),
});

export const SkillCategorySchema = z.object({
  category: z.string(),
  skills: z.array(z.string()).default([]),
});

export const ResumeProfileSchema = z.object({
  contact: ContactInfoSchema,
  headline: z.string().optional(),
  summary: z.string().default(""),
  skills: z.array(z.string()).default([]),
  skillCategories: z.array(SkillCategorySchema).optional(),
  experience: z.array(ExperienceEntrySchema).default([]),
  projects: z.array(ProjectEntrySchema).default([]),
  education: z.array(EducationEntrySchema).default([]),
  certifications: z.array(z.string()).default([]),
  achievements: z.array(z.string()).optional(),
  positionsOfResponsibility: z.array(z.string()).optional(),
});

export const CandidateProfileSchema = z.object({
  profile_id: z.string().regex(PROFILE_ID_REGEX),
  candidate: CandidateSchema,
  resume_raw: z.string(),
  resume_format: z.enum(["text", "pdf", "json"]).default("text"),
  resume_profile: ResumeProfileSchema.nullable().optional(),
  target_roles: z.array(z.string()).default([]),
  target_locations: z.array(z.string()).default([])
});

export type Candidate = z.infer<typeof CandidateSchema>;
export type ContactInfo = z.infer<typeof ContactInfoSchema>;
export type ExperienceEntry = z.infer<typeof ExperienceEntrySchema>;
export type ProjectEntry = z.infer<typeof ProjectEntrySchema>;
export type EducationEntry = z.infer<typeof EducationEntrySchema>;
export type SkillCategory = z.infer<typeof SkillCategorySchema>;
export type ResumeProfile = z.infer<typeof ResumeProfileSchema>;
export type CandidateProfile = z.infer<typeof CandidateProfileSchema>;
