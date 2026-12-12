import Link from "next/link";
import { ArrowLeft, Shield } from "lucide-react";

export default function PrivacyPage() {
  return (
    <div className="max-w-3xl mx-auto py-12 px-4 sm:px-6 space-y-6">
      <Link
        href="/"
        className="inline-flex items-center gap-1.5 text-xs font-medium text-gray-500 hover:text-gray-900"
      >
        <ArrowLeft className="h-3.5 w-3.5" /> Back to Search
      </Link>

      <div className="space-y-2">
        <div className="inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-800">
          <Shield className="h-3.5 w-3.5" /> Privacy &amp; Data Handling
        </div>
        <h1 className="font-serif text-3xl sm:text-4xl text-gray-900 tracking-tight">
          Your data stays in your workspace
        </h1>
        <p className="text-sm text-gray-600 leading-relaxed">
          The Closer is designed as a human-in-the-loop job search copilot. Resumes, tailored artifacts,
          and outreach drafts remain inside your configured SQLite / PostgreSQL database and local file storage.
        </p>
      </div>

      <div className="rounded-2xl border border-gray-200 bg-white p-6 space-y-4 text-sm text-gray-700 leading-relaxed">
        <div>
          <h2 className="font-semibold text-gray-900 mb-1">1. Resume &amp; Candidate Profile</h2>
          <p>
            Uploaded PDF/TXT resumes are parsed for matching and tailoring solely within your deployment. You can
            replace or remove your stored resume at any time from the Discovered Opportunities page.
          </p>
        </div>
        <div>
          <h2 className="font-semibold text-gray-900 mb-1">2. Outreach Credentials &amp; Guards</h2>
          <p>
            Gmail OAuth tokens and SMTP credentials are read from your environment configuration and never
            shared with third parties. Opt-out suppressions, 30-day deduplication, and dry-run defaults protect
            recipients and sender reputation.
          </p>
        </div>
        <div>
          <h2 className="font-semibold text-gray-900 mb-1">3. Audit Timeline</h2>
          <p>
            Pipeline transitions and dispatch attempts are recorded in an append-only audit log so you always have a
            verifiable record of what was tailored, approved, and sent.
          </p>
        </div>
      </div>
    </div>
  );
}
