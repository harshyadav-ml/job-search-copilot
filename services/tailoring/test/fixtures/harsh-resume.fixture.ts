import type { PdfTailoringRun } from "@copilot/pdf";

/**
 * Fixture built verbatim from Harsh Yadav's updated sample resume
 * ("AI/ML Intern Candidate", two Education entries, 4 Skill categories,
 * Job Search Copilot + Hearing Test Result Classification) tailored to an
 * AI/ML Intern target role (with 58 -> 74 comparison score, risk flags, and gaps).
 */
export const HARSH_UPDATED_RESUME_FIXTURE: PdfTailoringRun = {
  id: "run_harsh_updated_01",
  createdAt: "2026-12-12T04:00:00Z",
  resumeProfile: {
    contact: {
      name: "Harsh Yadav",
      email: "harshyadavjpr1206@gmail.com",
      phone: "9588025235",
      location: "Jaipur, India",
      linkedin: "linkedin.com/in/harshyadav-ml",
      github: "github.com/harshyadav-ml",
    },
    headline: "AI/ML Intern Candidate",
    summary:
      "B.Tech IT student (2027) seeking an AI/ML internship. Built a 3-service job search platform using FastAPI, Next.js, PostgreSQL and Llama 3.3, and a hearing test classifier with 91.3% test accuracy on 5,000+ records. Interested in reliable LLM applications and backend development.",
    skillCategories: [
      {
        category: "Languages & DB",
        skills: ["Python", "TypeScript", "SQL", "PostgreSQL", "C/C++"],
      },
      {
        category: "AI & ML",
        skills: [
          "Scikit-learn",
          "NumPy",
          "Pandas",
          "Groq (Llama 3.3)",
          "Prompt Engineering",
          "LLM Guardrails",
        ],
      },
      {
        category: "Backend & Web",
        skills: ["FastAPI", "Next.js", "REST APIs", "Pydantic", "Zod", "Prisma"],
      },
      {
        category: "Tools & DevOps",
        skills: [
          "Docker",
          "Git",
          "GitHub",
          "Selenium",
          "BeautifulSoup",
          "Pytest",
          "Linux",
        ],
      },
    ],
    skills: [
      "Python",
      "TypeScript",
      "SQL",
      "PostgreSQL",
      "C/C++",
      "Scikit-learn",
      "NumPy",
      "Pandas",
      "Groq (Llama 3.3)",
      "Prompt Engineering",
      "LLM Guardrails",
      "FastAPI",
      "Next.js",
      "REST APIs",
      "Pydantic",
      "Zod",
      "Prisma",
      "Docker",
      "Git",
      "GitHub",
      "Selenium",
      "BeautifulSoup",
      "Pytest",
      "Linux",
    ],
    education: [
      {
        institution: "Engineering College Ajmer",
        degree: "Bachelor of Technology",
        field: "Information Technology",
        graduationDate: "08/2023 – 06/2027",
        location: "Ajmer, Rajasthan",
        gpa: "",
      },
      {
        institution: "Daksh Gurukul (IIT Guwahati) × Masai School",
        degree: "Credit-Linked Program in Artificial Intelligence & Machine Learning",
        field: "",
        graduationDate: "05/2025 – 09/2026",
        location: "",
        gpa: "",
        details:
          "Classical ML (Ensemble Methods, SVMs, Clustering), Deep Learning (CNNs, RNNs, Attention & Transformers), NLP, Generative Models, Regularization, and Model Deployment.",
        url: "https://drive.google.com/file/d/10xlU-_w7oobxDVEL_DfHoA5c_3pLtUNr/view?usp=sharing",
      },
    ],
    experience: [],
    projects: [
      {
        name: "Job Search Copilot — Unified AI Job Discovery, Tailoring & Outreach Pipeline",
        description: "08/2026 – Present",
        dates: "08/2026 – Present",
        url: "https://github.com/harshyadav-ml/job-search-copilot",
        technologies: ["Python", "TypeScript", "FastAPI", "Next.js", "PostgreSQL", "Docker", "Groq (Llama 3.3)"],
        bullets: [
          "Architected a 4-service TypeScript and Python monorepo (Next.js 14, FastAPI, SQLite/PostgreSQL) enforcing cross-language schema parity (Zod -> JSON Schema -> Pydantic) with automated contract-drift checks in GitHub Actions CI.",
          "Built an asynchronous Discovery Service integrating RemoteOK API, Naukri (3-tier Selenium/BeautifulSoup/REST fallback), and Wellfound (Firecrawl) with canonical URL normalization, SHA-256 job_id hashing, and cross-platform deduplication.",
          "Engineered a Groq (Llama 3.3 70B) resume tailoring pipeline (temperature=0, 429 retry pacing) with strict Zod validation, regex/lexicon hallucination heuristics, and an immutable Evidence Ledger grounding all downstream claims.",
          "Implemented a finite state machine gateway with human-in-the-loop approval gates, a 7-rule pre-send outreach validator (30-day dedupe, opt-out & send caps, Gmail API/SMTP), and 150 automated CI tests (97 pytest, 53 Node/TS).",
        ],
      },
      {
        name: "Hearing Test Result Classification using Machine Learning",
        description: "02/2026 – 03/2026",
        dates: "02/2026 – 03/2026",
        url: "https://colab.research.google.com/drive/1LkL19-D0RUAIuu7KSqhTvWHWjQl9X-6G?usp=sharing",
        technologies: ["Python", "Scikit-learn", "NumPy", "Pandas"],
        bullets: [
          "Built an end-to-end classification pipeline on 5,000+ hearing-test records using Gaussian Naive Bayes, achieving 91.3% test accuracy and 0.93 F1-score.",
          "Engineered a custom Chebyshev Metric Classifier from scratch in NumPy, implementing standardized Z-score aggregation and dynamic outlier rejection derived from Chebyshev's Inequality.",
          "Evaluated performance trade-offs using normalized confusion matrices, precision-recall curves, and ROC-AUC metrics.",
        ],
      },
    ],
    certifications: [],
  },
  jdProfile: {
    jobTitle: "ML Intern",
    company: "Applied AI Labs",
    requiredSkills: ["Python", "Scikit-learn", "FastAPI", "PostgreSQL", "Docker"],
    preferredSkills: ["LLM Guardrails", "ROC-AUC", "PyTorch", "Kubernetes"],
    tools: ["Git", "Pytest", "REST APIs"],
    keywords: ["Python", "Scikit-learn", "FastAPI", "LLM Guardrails", "ROC-AUC", "PyTorch", "Kubernetes"],
  },
  originalScore: {
    overallScore: 58,
    criticalMissingRequirements: ["PyTorch", "Kubernetes"],
  },
  tailoredScore: {
    overallScore: 74,
    criticalMissingRequirements: ["PyTorch", "Kubernetes"],
  },
  tailoredResume: {
    tailoredSummary:
      "B.Tech IT student (2027) seeking an AI/ML internship. Built a 3-service job search platform using FastAPI, Next.js, PostgreSQL and Llama 3.3, and a hearing test classifier with 91.3% test accuracy on 5,000+ records. Interested in reliable LLM applications and backend development.",
    tailoredSkills: [
      "Python",
      "Scikit-learn",
      "FastAPI",
      "LLM Guardrails",
      "Groq (Llama 3.3)",
      "PostgreSQL",
      "Docker",
      "TypeScript",
      "Next.js",
      "NumPy",
      "Pandas",
      "SQL",
      "Pydantic",
      "Zod",
      "Prisma",
      "REST APIs",
      "Prompt Engineering",
      "Pytest",
      "Git",
      "GitHub",
      "Selenium",
      "BeautifulSoup",
      "Linux",
      "C/C++",
    ],
    tailoredExperience: [
      {
        company: "Job Search Copilot — Unified AI Job Discovery, Tailoring & Outreach Pipeline",
        title: "Project",
        bullets: [
          {
            original:
              "Architected a 4-service TypeScript and Python monorepo (Next.js 14, FastAPI, SQLite/PostgreSQL) enforcing cross-language schema parity (Zod -> JSON Schema -> Pydantic) with automated contract-drift checks in GitHub Actions CI.",
            tailored:
              "Architected a 4-service TypeScript and Python monorepo (Next.js 14, FastAPI, SQLite/PostgreSQL) enforcing cross-language schema parity (Zod -> JSON Schema -> Pydantic) with automated contract-drift checks in GitHub Actions CI.",
            changeReason: "Already aligned with FastAPI and PostgreSQL requirements.",
            keywordsAddressed: ["Python", "FastAPI", "PostgreSQL"],
            confidence: "high",
            riskFlag: "",
            confirmed: true,
            reviewAction: "accept",
          },
          {
            original:
              "Built an asynchronous Discovery Service integrating RemoteOK API, Naukri (3-tier Selenium/BeautifulSoup/REST fallback), and Wellfound (Firecrawl) with canonical URL normalization, SHA-256 job_id hashing, and cross-platform deduplication.",
            tailored:
              "Built an asynchronous Discovery Service integrating RemoteOK API, Naukri (3-tier Selenium/BeautifulSoup/REST fallback), and Wellfound (Firecrawl) with canonical URL normalization, SHA-256 job_id hashing, and cross-platform deduplication.",
            changeReason: "Retained concrete data-ingestion architecture unchanged.",
            keywordsAddressed: ["REST APIs"],
            confidence: "high",
            riskFlag: "",
            confirmed: true,
            reviewAction: "accept",
          },
          {
            original:
              "Engineered a Groq (Llama 3.3 70B) resume tailoring pipeline (temperature=0, 429 retry pacing) with strict Zod validation, regex/lexicon hallucination heuristics, and an immutable Evidence Ledger grounding all downstream claims.",
            tailored:
              "Engineered a Groq (Llama 3.3 70B) production LLM guardrails and resume tailoring pipeline (temperature=0, 429 retry pacing) with strict Zod validation, regex/lexicon hallucination heuristics, and an immutable Evidence Ledger grounding all downstream claims.",
            changeReason: "Surfaced LLM guardrails alignment directly matching the job description.",
            keywordsAddressed: ["LLM Guardrails"],
            confidence: "medium",
            riskFlag: "Verify: production framing on student project",
            confirmed: true,
            reviewAction: "edit",
          },
          {
            original:
              "Implemented a finite state machine gateway with human-in-the-loop approval gates, a 7-rule pre-send outreach validator (30-day dedupe, opt-out & send caps, Gmail API/SMTP), and 150 automated CI tests (97 pytest, 53 Node/TS).",
            tailored:
              "Implemented an end-to-end backend gateway and finite state machine with human-in-the-loop approval gates, a 7-rule pre-send validator (30-day dedupe, opt-out & send caps, Gmail API/SMTP), and 150 automated CI tests (97 pytest, 53 Node/TS).",
            changeReason: "Highlighted end-to-end backend ownership; reverted by user back to original phrasing.",
            keywordsAddressed: ["Pytest"],
            confidence: "low",
            riskFlag: "Verify: unrequested phrasing change",
            confirmed: false,
            reviewAction: "revert",
          },
        ],
      },
      {
        company: "Hearing Test Result Classification using Machine Learning",
        title: "Project",
        bullets: [
          {
            original:
              "Built an end-to-end classification pipeline on 5,000+ hearing-test records using Gaussian Naive Bayes, achieving 91.3% test accuracy and 0.93 F1-score.",
            tailored:
              "Built an end-to-end Scikit-learn classification pipeline on 5,000+ hearing-test records using Gaussian Naive Bayes, achieving 91.3% test accuracy and 0.93 F1-score.",
            changeReason: "Explicitly surfaced Scikit-learn library keyword present in skills.",
            keywordsAddressed: ["Scikit-learn"],
            confidence: "high",
            riskFlag: "",
            confirmed: true,
            reviewAction: "accept",
          },
          {
            original:
              "Engineered a custom Chebyshev Metric Classifier from scratch in NumPy, implementing standardized Z-score aggregation and dynamic outlier rejection derived from Chebyshev's Inequality.",
            tailored:
              "Engineered a custom Chebyshev Metric Classifier from scratch in NumPy, implementing standardized Z-score aggregation and dynamic outlier rejection derived from Chebyshev's Inequality.",
            changeReason: "Core algorithmic implementation kept verbatim.",
            keywordsAddressed: [],
            confidence: "high",
            riskFlag: "",
            confirmed: true,
            reviewAction: "accept",
          },
          {
            original:
              "Evaluated performance trade-offs using normalized confusion matrices, precision-recall curves, and ROC-AUC metrics.",
            tailored:
              "Evaluated model performance trade-offs using normalized confusion matrices, precision-recall curves, and ROC-AUC metrics.",
            changeReason: "Added minor 'model' keyword context for ML screening clarity.",
            keywordsAddressed: ["ROC-AUC"],
            confidence: "high",
            riskFlag: "Verify: NLP framing check",
            confirmed: true,
            reviewAction: "accept",
          },
        ],
      },
    ],
  },
  gaps: [
    {
      name: "PyTorch",
      importance: "high",
      jdEvidence: "JD asks for hands-on PyTorch training pipelines",
      resumeEvidence: "Deep Learning coursework listed, but PyTorch framework is absent",
      suggestedAction: "Only add PyTorch if you have built and can discuss a PyTorch project.",
      canSafelyAdd: false,
    },
    {
      name: "Kubernetes",
      importance: "medium",
      jdEvidence: "Preferred qualification mentions containerized deployment with Kubernetes",
      resumeEvidence: "Docker is listed; Kubernetes is not evidenced",
      suggestedAction: "Do not add Kubernetes unless you have deployed clusters.",
      canSafelyAdd: false,
    },
    {
      name: "Automated Testing (Pytest)",
      importance: "medium",
      jdEvidence: "JD requires unit testing experience in Python",
      resumeEvidence: "97 pytest automated CI tests evidenced in Job Search Copilot",
      suggestedAction: "Already evidenced cleanly in skills and project bullet 4.",
      canSafelyAdd: true,
    },
  ],
};

/**
 * Companion fixture preserving the original two-project resume (with Zomato
 * 51,000+ records and unverified summary claims for Part C #7 & Part D #2).
 */
export const HARSH_ZOMATO_FIXTURE: PdfTailoringRun = {
  id: "run_harsh_zomato_01",
  createdAt: "2026-12-12T04:00:00Z",
  resumeProfile: {
    contact: {
      name: "Harsh Yadav",
      email: "harshyadavjpr1206@gmail.com",
      phone: "9588025235",
      location: "Jaipur, India",
      linkedin: "linkedin.com/in/harshyadav-ml",
    },
    headline: "Machine Learning Intern",
    summary:
      "Results-driven and analytical B.Tech IT student with hands-on experience in supervised and unsupervised machine learning. Proficient in Python, SQL, NumPy, Pandas, Scikit-learn, and data visualization. Experienced in regression, classification, clustering, and time series modeling with strong foundation in model evaluation and optimization.",
    skillCategories: [
      { category: "Languages & Databases", skills: ["Python", "SQL", "C/C++"] },
      {
        category: "Libraries & Frameworks",
        skills: ["NumPy", "Pandas", "Scikit-learn", "Matplotlib", "Seaborn"],
      },
      {
        category: "ML & Modeling",
        skills: ["Supervised Learning", "Gaussian Naive Bayes", "Feature Scaling", "ROC-AUC"],
      },
      {
        category: "Developer Tools",
        skills: ["Git", "GitHub", "Google Colab", "Linux", "Jupyter"],
      },
    ],
    skills: [
      "Python",
      "SQL",
      "C/C++",
      "NumPy",
      "Pandas",
      "Scikit-learn",
      "Matplotlib",
      "Seaborn",
      "Supervised Learning",
      "Gaussian Naive Bayes",
      "Feature Scaling",
      "ROC-AUC",
      "Git",
      "GitHub",
      "Google Colab",
      "Linux",
      "Jupyter",
    ],
    education: [
      {
        institution: "Engineering College Ajmer",
        degree: "Bachelor of Technology",
        field: "Information Technology",
        graduationDate: "08/2023 – 06/2027",
        location: "Ajmer, Rajasthan",
        gpa: "",
      },
    ],
    experience: [],
    projects: [
      {
        name: "Hearing Test Result Classification using Machine Learning",
        description: "05/2026 – 06/2026",
        dates: "05/2026 – 06/2026",
        url: "https://colab.research.google.com/drive/1LkL19-D0RUAIuu7KSqhTvWHWjQl9X-6G?usp=sharing",
        technologies: ["Python", "NumPy", "Scikit-learn"],
        bullets: [
          "Built an end-to-end classification pipeline on 5,000+ hearing-test records using Gaussian Naive Bayes, achieving 91.3% test accuracy and 0.93 F1-score.",
          "Engineered a custom Chebyshev Metric Classifier from scratch in NumPy, implementing standardized Z-score aggregation and dynamic outlier rejection derived from Chebyshev's Inequality.",
          "Evaluated performance trade-offs using normalized confusion matrices, precision-recall curves, and ROC-AUC metrics.",
        ],
      },
      {
        name: "Zomato Restaurant Data Analysis",
        description: "10/2025 – 11/2025",
        dates: "10/2025 – 11/2025",
        url: "https://colab.research.google.com/drive/1hL-759gARpIDcfQ-GmfZ9awwukNv7feA?usp=sharing",
        technologies: ["Python", "Pandas", "Seaborn", "Matplotlib"],
        bullets: [
          "Built an automated data cleaning and wrangling pipeline across 51,000+ restaurant records to evaluate pricing elasticity, ratings, and location hubs.",
          "Reduced high-cardinality categorical features and mapped multi-variable distributions using Seaborn and Matplotlib to identify high-performing dining clusters.",
        ],
      },
    ],
    certifications: [],
  },
  jdProfile: {
    jobTitle: "Machine Learning Intern",
    company: "DataCraft Analytics",
    requiredSkills: ["Python", "Scikit-learn", "Pandas", "ROC-AUC"],
    preferredSkills: ["PyTorch"],
    tools: ["Git"],
    keywords: ["Python", "Scikit-learn", "Pandas", "ROC-AUC", "PyTorch"],
  },
  originalScore: { overallScore: 58 },
  tailoredScore: { overallScore: 74, criticalMissingRequirements: ["PyTorch"] },
  tailoredResume: {
    tailoredSummary:
      "Results-driven and analytical B.Tech IT student with hands-on experience in supervised and unsupervised machine learning. Proficient in Python, SQL, NumPy, Pandas, Scikit-learn, and data visualization. Experienced in regression, classification, clustering, and time series modeling with strong foundation in model evaluation and optimization.",
    tailoredSkills: [
      "Python",
      "SQL",
      "C/C++",
      "NumPy",
      "Pandas",
      "Scikit-learn",
      "Matplotlib",
      "Seaborn",
      "Supervised Learning",
      "Gaussian Naive Bayes",
      "Feature Scaling",
      "ROC-AUC",
      "Git",
      "GitHub",
      "Google Colab",
      "Linux",
      "Jupyter",
    ],
    tailoredExperience: [
      {
        company: "Hearing Test Result Classification using Machine Learning",
        title: "Project",
        bullets: [
          {
            original:
              "Built an end-to-end classification pipeline on 5,000+ hearing-test records using Gaussian Naive Bayes, achieving 91.3% test accuracy and 0.93 F1-score.",
            tailored:
              "Built an end-to-end Scikit-learn classification pipeline on 5,000+ hearing-test records using Gaussian Naive Bayes, achieving 91.3% test accuracy and 0.93 F1-score.",
            changeReason: "Matched Scikit-learn keyword in ML bullet.",
            keywordsAddressed: ["Scikit-learn"],
            confidence: "high",
            riskFlag: "",
            confirmed: true,
            reviewAction: "accept",
          },
          {
            original:
              "Engineered a custom Chebyshev Metric Classifier from scratch in NumPy, implementing standardized Z-score aggregation and dynamic outlier rejection derived from Chebyshev's Inequality.",
            tailored:
              "Engineered a custom Chebyshev Metric Classifier from scratch in NumPy, implementing standardized Z-score aggregation and dynamic outlier rejection derived from Chebyshev's Inequality.",
            changeReason: "No change needed.",
            keywordsAddressed: [],
            confidence: "high",
            riskFlag: "",
            confirmed: true,
            reviewAction: "accept",
          },
          {
            original:
              "Evaluated performance trade-offs using normalized confusion matrices, precision-recall curves, and ROC-AUC metrics.",
            tailored:
              "Evaluated performance trade-offs using normalized confusion matrices, precision-recall curves, and ROC-AUC metrics.",
            changeReason: "Already highlights ROC-AUC metrics.",
            keywordsAddressed: ["ROC-AUC"],
            confidence: "high",
            riskFlag: "",
            confirmed: true,
            reviewAction: "accept",
          },
        ],
      },
      {
        company: "Zomato Restaurant Data Analysis",
        title: "Project",
        bullets: [
          {
            original:
              "Built an automated data cleaning and wrangling pipeline across 51,000+ restaurant records to evaluate pricing elasticity, ratings, and location hubs.",
            tailored:
              "Built an automated Pandas data cleaning and wrangling pipeline across 51,000+ restaurant records to evaluate pricing elasticity, ratings, and location hubs.",
            changeReason: "Matched Pandas keyword cleanly.",
            keywordsAddressed: ["Pandas"],
            confidence: "medium",
            riskFlag: "Verify: Pandas usage in EDA script",
            confirmed: true,
            reviewAction: "accept",
          },
          {
            original:
              "Reduced high-cardinality categorical features and mapped multi-variable distributions using Seaborn and Matplotlib to identify high-performing dining clusters.",
            tailored:
              "Reduced high-cardinality categorical features and mapped multi-variable distributions using Seaborn and Matplotlib to identify high-performing dining clusters.",
            changeReason: "Retained exact analysis outcome.",
            keywordsAddressed: [],
            confidence: "high",
            riskFlag: "",
            confirmed: true,
            reviewAction: "accept",
          },
        ],
      },
    ],
  },
  gaps: [
    {
      name: "PyTorch",
      importance: "high",
      jdEvidence: "Preferred framework for neural network prototyping",
      resumeEvidence: "Not listed in resume",
      suggestedAction: "Only add PyTorch if you have hands-on experience.",
      canSafelyAdd: false,
    },
  ],
};
