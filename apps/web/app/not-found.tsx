import Link from "next/link";

export default function NotFound() {
  return (
    <div className="flex min-h-[65vh] flex-col items-center justify-center text-center px-4">
      <span className="inline-flex items-center rounded-full border border-gray-200 bg-gray-50 px-3 py-1 text-xs font-medium text-gray-500 mb-4">
        404 — Page Not Found
      </span>
      <h1 className="font-serif text-3xl sm:text-4xl font-normal tracking-tight text-gray-900 mb-2">
        We couldn&apos;t find that page
      </h1>
      <p className="text-sm text-gray-500 max-w-md mb-6">
        The link may have moved or the role URL is no longer active. Jump back to Search or your Discovered Opportunities.
      </p>
      <div className="flex flex-wrap items-center justify-center gap-3">
        <Link
          href="/"
          className="bg-[#25D366] text-white rounded-full px-6 py-2.5 text-sm font-medium hover:scale-[1.02] transition-transform"
        >
          Back to Search
        </Link>
        <Link
          href="/shortlist"
          className="border border-gray-200 bg-white text-gray-800 rounded-full px-6 py-2.5 text-sm font-medium hover:bg-gray-50 transition-colors"
        >
          Discovered Opportunities
        </Link>
      </div>
    </div>
  );
}
