import Link from "next/link";
import { ArrowLeft, FileCheck2 } from "lucide-react";

export default function TermsPage() {
  return (
    <div className="max-w-3xl mx-auto py-12 px-4 sm:px-6 space-y-6">
      <Link
        href="/"
        className="inline-flex items-center gap-1.5 text-xs font-medium text-gray-500 hover:text-gray-900"
      >
        <ArrowLeft className="h-3.5 w-3.5" /> Back to Search
      </Link>

      <div className="space-y-2">
        <div className="inline-flex items-center gap-2 rounded-full border border-gray-200 bg-gray-50 px-3 py-1 text-xs font-medium text-gray-700">
          <FileCheck2 className="h-3.5 w-3.5" /> Usage &amp; Safety Terms
        </div>
        <h1 className="font-serif text-3xl sm:text-4xl text-gray-900 tracking-tight">
          Responsible, human-approved outreach
        </h1>
        <p className="text-sm text-gray-600 leading-relaxed">
          The Closer enforces strict truthfulness and human-approval gates across discovery, tailoring, and email
          dispatch.
        </p>
      </div>

      <div className="rounded-2xl border border-gray-200 bg-white p-6 space-y-4 text-sm text-gray-700 leading-relaxed">
        <div>
          <h2 className="font-semibold text-gray-900 mb-1">1. Evidence-Backed Truthfulness</h2>
          <p>
            Tailored resumes and outreach drafts are constrained by your Evidence Ledger. You are responsible for
            reviewing flagged claims, reverting inaccuracies, and confirming accuracy before unlocking email outreach.
          </p>
        </div>
        <div>
          <h2 className="font-semibold text-gray-900 mb-1">2. Explicit Human Approval</h2>
          <p>
            No email is dispatched automatically. Live sends require explicit click confirmation, verified sender
            alignment, and server-side live dispatch opt-in.
          </p>
        </div>
        <div>
          <h2 className="font-semibold text-gray-900 mb-1">3. Rate Limits &amp; Opt-Out Compliance</h2>
          <p>
            Default daily and session send caps, 30-day recipient deduplication, and opt-out suppression lists are
            enforced to respect recipient boundaries and third-party platform policies.
          </p>
        </div>
      </div>
    </div>
  );
}
