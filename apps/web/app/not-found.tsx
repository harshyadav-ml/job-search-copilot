import Link from "next/link";

export default function NotFound() {
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center text-center px-4">
      <h2 className="font-serif text-3xl font-bold text-gray-900 mb-2">Page Not Found</h2>
      <p className="text-gray-500 mb-6">Could not find requested resource</p>
      <Link
        href="/"
        className="bg-[#25D366] text-white rounded-full px-6 py-2.5 text-sm font-medium hover:scale-[1.02] transition-transform"
      >
        Return Home
      </Link>
    </div>
  );
}
