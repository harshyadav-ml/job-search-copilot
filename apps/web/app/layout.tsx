import "./globals.css";
import React from "react";
import { Navbar } from "@/components/Navbar";
import { PipelineProvider } from "@/context/PipelineContext";

export const metadata = {
  title: "The Closer — Find Your Next Startup Job",
  description: "End-to-end truth-grounded job discovery, resume tailoring, and warm founder outreach.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700&family=Playfair+Display:ital,wght@0,400;0,500;0,600;0,700;0,800;0,900;1,400;1,600&family=Newsreader:ital,opsz,wght@0,6..72,400;0,6..72,500;0,6..72,600;0,6..72,700;1,6..72,400&display=swap"
          rel="stylesheet"
        />
      </head>
      <body className="min-h-screen bg-white text-gray-900 font-sans antialiased selection:bg-[#25D366]/20">
        {/* PipelineProvider wraps the entire app so search state persists across all tab navigations */}
        <PipelineProvider>
          <div className="relative flex min-h-screen flex-col bg-white">
            <Navbar />
            <main className="flex-1 bg-white">
              {children}
            </main>
          </div>
        </PipelineProvider>
      </body>
    </html>
  );
}
