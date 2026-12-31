export function Footer() {
  return (
    <footer className="border-t border-slate-200 bg-white mt-auto">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 py-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs text-slate-500">
        <p className="leading-relaxed">
          AI Medical Label Reader extracts printed packaging information only. It
          does not provide medical diagnosis, dosage recommendations,
          prescriptions, or treatment advice.
        </p>
        <p className="whitespace-nowrap shrink-0 text-slate-500">
          AI Medical Label Reader · OCR &amp; Packaging Documentation
        </p>
      </div>
    </footer>
  );
}
