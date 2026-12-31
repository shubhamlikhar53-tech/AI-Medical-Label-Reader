import { useEffect, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Building2,
  FlaskConical,
  Info,
  Package,
  Search,
} from 'lucide-react';
import {
  getMedicineById,
  searchMedicineCatalog,
} from '../../services/apiClient';
import type { MedicineCatalogEntry } from '../../types/scan';

interface MedicineCatalogScreenProps {
  initialSelectedMedicineId?: string | null;
  initialSearchQuery?: string;
}

export function MedicineCatalogScreen({
  initialSelectedMedicineId = null,
  initialSearchQuery = '',
}: MedicineCatalogScreenProps) {
  const [query, setQuery] = useState(initialSearchQuery);
  const [debouncedQuery, setDebouncedQuery] = useState(initialSearchQuery);
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [categories, setCategories] = useState<string[]>([]);
  const [medicines, setMedicines] = useState<MedicineCatalogEntry[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [selectedMedicine, setSelectedMedicine] =
    useState<MedicineCatalogEntry | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(query);
    }, 220);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setIsLoading(true);
      setError(null);
      try {
        const res = await searchMedicineCatalog({
          q: debouncedQuery,
          category: selectedCategory,
          limit: 250,
          offset: 0,
        });
        if (cancelled) return;
        setMedicines(res.medicines);
        setTotalCount(res.total);
        if (res.categories.length > 0) {
          setCategories(res.categories);
        }
        setSelectedMedicine((prev) => {
          if (prev && res.medicines.some((m) => m.medicine_id === prev.medicine_id)) {
            return prev;
          }
          if (initialSelectedMedicineId) {
            const matched = res.medicines.find(
              (m) => m.medicine_id === initialSelectedMedicineId
            );
            if (matched) return matched;
          }
          return res.medicines[0] ?? null;
        });
      } catch (err) {
        if (cancelled) return;
        setError(
          err instanceof Error
            ? err.message
            : 'Unable to query medicine catalog.'
        );
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [debouncedQuery, selectedCategory, initialSelectedMedicineId]);

  useEffect(() => {
    if (!initialSelectedMedicineId) return;
    let cancelled = false;
    void getMedicineById(initialSelectedMedicineId)
      .then((entry) => {
        if (!cancelled) {
          setSelectedMedicine(entry);
        }
      })
      .catch(() => {
        // Non-fatal if list already loaded
      });
    return () => {
      cancelled = true;
    };
  }, [initialSelectedMedicineId]);

  return (
    <section aria-labelledby="catalog-heading" className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h1
            id="catalog-heading"
            className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 text-balance"
          >
            Medicine Catalog
          </h1>
          <p className="mt-1 text-sm text-slate-600 max-w-2xl">
            Search structured medicine reference entries stored permanently in
            SQLite by brand name, generic name, active ingredient, strength, or
            manufacturer.
          </p>
        </div>

        <div className="text-xs text-slate-600 tabular-nums shrink-0">
          Showing <span className="font-semibold text-slate-900">{medicines.length}</span> of{' '}
          <span className="font-semibold text-slate-900">{totalCount}</span> reference entries
        </div>
      </div>

      {/* Search & Category Controls */}
      <div className="bg-white border border-slate-200 rounded-xl shadow-xs p-5 space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="md:col-span-8 relative">
            <label htmlFor="catalog-search-input" className="sr-only">
              Search medicines
            </label>
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              id="catalog-search-input"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search brand, generic name, ingredient, strength (e.g. 500 mg), or manufacturer..."
              className="w-full pl-10 pr-4 py-2.5 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            />
          </div>

          <div className="md:col-span-4">
            <label htmlFor="catalog-category-select" className="sr-only">
              Filter by category
            </label>
            <select
              id="catalog-category-select"
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value)}
              className="w-full px-3.5 py-2.5 text-sm text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            >
              <option value="All">All Categories</option>
              {categories.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex items-start gap-2 text-xs text-slate-500">
          <Info className="w-3.5 h-3.5 text-blue-700 mt-0.5 shrink-0" />
          <span>
            Reference catalog entries represent packaging metadata stored in
            SQLite. They are separate from scanned packaging records and do not
            provide medical advice or dosage guidance.
          </span>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          <AlertCircle className="w-4 h-4 text-red-700 mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Medicine List */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl shadow-xs overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-2 bg-slate-50/60">
            <h2 className="text-sm font-semibold text-slate-900">
              Medicine Database Entries
            </h2>
            <span className="text-xs text-slate-500 tabular-nums">
              {selectedCategory === 'All' ? 'All Categories' : selectedCategory}
            </span>
          </div>

          {isLoading ? (
            <div className="p-8 text-center text-sm text-slate-500">
              Loading Medicine Catalog from SQLite...
            </div>
          ) : medicines.length === 0 ? (
            <div className="p-8 text-center space-y-2">
              <p className="text-sm font-medium text-slate-800">
                No matching medicine entries found
              </p>
              <p className="text-xs text-slate-500">
                Try searching a different brand name, generic compound, strength,
                or reset the category filter.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-200 max-h-[600px] overflow-y-auto">
              {medicines.map((med) => {
                const isSelected =
                  selectedMedicine?.medicine_id === med.medicine_id;
                return (
                  <button
                    key={med.medicine_id}
                    type="button"
                    onClick={() => setSelectedMedicine(med)}
                    className={`w-full text-left px-5 py-3.5 transition-colors cursor-pointer flex items-start justify-between gap-4 ${
                      isSelected
                        ? 'bg-blue-50/70'
                        : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-baseline gap-2 flex-wrap">
                        <span className="text-sm font-semibold text-slate-900">
                          {med.brand_name}
                        </span>
                        <span className="text-xs font-mono text-blue-700 tabular-nums">
                          {med.strength}
                        </span>
                      </div>
                      <p className="text-xs text-slate-600 truncate">
                        {med.generic_name} · {med.dosage_form}
                      </p>
                      <p className="text-[11px] text-slate-500 truncate">
                        {med.manufacturer}
                      </p>
                    </div>
                    <div className="text-right shrink-0 space-y-1">
                      <span className="block text-[11px] font-mono text-slate-500 tabular-nums">
                        {med.medicine_id}
                      </span>
                      <span className="block text-[11px] text-slate-600">
                        {med.category}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Right: Medicine Information Screen */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl shadow-xs p-6 space-y-5 lg:sticky lg:top-24">
          <div className="border-b border-slate-200 pb-4 flex items-start justify-between gap-3">
            <div>
              <p className="text-[11px] font-medium uppercase tracking-wider text-blue-700">
                Medicine Information
              </p>
              <h2 className="mt-1 text-lg font-bold text-slate-900">
                {selectedMedicine
                  ? selectedMedicine.brand_name
                  : 'Select a Medicine'}
              </h2>
              {selectedMedicine && (
                <p className="mt-0.5 text-xs text-slate-600">
                  {selectedMedicine.generic_name}
                </p>
              )}
            </div>
            {selectedMedicine && (
              <span className="text-xs font-mono text-slate-500 tabular-nums shrink-0">
                {selectedMedicine.medicine_id}
              </span>
            )}
          </div>

          {selectedMedicine ? (
            <dl className="divide-y divide-slate-200 text-sm">
              <div className="py-3 grid grid-cols-3 gap-3">
                <dt className="text-xs font-medium text-slate-500">
                  Brand Name
                </dt>
                <dd className="col-span-2 font-medium text-slate-900">
                  {selectedMedicine.brand_name}
                </dd>
              </div>
              <div className="py-3 grid grid-cols-3 gap-3">
                <dt className="text-xs font-medium text-slate-500">
                  Generic Name
                </dt>
                <dd className="col-span-2 text-slate-800">
                  {selectedMedicine.generic_name}
                </dd>
              </div>
              <div className="py-3 grid grid-cols-3 gap-3">
                <dt className="text-xs font-medium text-slate-500">Strength</dt>
                <dd className="col-span-2 font-mono text-slate-900 tabular-nums">
                  {selectedMedicine.strength}
                </dd>
              </div>
              <div className="py-3 grid grid-cols-3 gap-3">
                <dt className="text-xs font-medium text-slate-500 flex items-center gap-1.5">
                  <FlaskConical className="w-3.5 h-3.5 text-slate-400" />
                  Ingredients
                </dt>
                <dd className="col-span-2 text-slate-800">
                  {selectedMedicine.active_ingredients}
                </dd>
              </div>
              <div className="py-3 grid grid-cols-3 gap-3">
                <dt className="text-xs font-medium text-slate-500 flex items-center gap-1.5">
                  <BookOpen className="w-3.5 h-3.5 text-slate-400" />
                  Dosage Form
                </dt>
                <dd className="col-span-2 text-slate-800">
                  {selectedMedicine.dosage_form}
                </dd>
              </div>
              <div className="py-3 grid grid-cols-3 gap-3">
                <dt className="text-xs font-medium text-slate-500 flex items-center gap-1.5">
                  <Building2 className="w-3.5 h-3.5 text-slate-400" />
                  Manufacturer
                </dt>
                <dd className="col-span-2 text-slate-800">
                  {selectedMedicine.manufacturer}
                </dd>
              </div>
              <div className="py-3 grid grid-cols-3 gap-3">
                <dt className="text-xs font-medium text-slate-500">Category</dt>
                <dd className="col-span-2 text-slate-800">
                  {selectedMedicine.category}
                </dd>
              </div>
              <div className="py-3 grid grid-cols-3 gap-3">
                <dt className="text-xs font-medium text-slate-500 flex items-center gap-1.5">
                  <Package className="w-3.5 h-3.5 text-slate-400" />
                  Packaging Info
                </dt>
                <dd className="col-span-2 text-slate-700">
                  {selectedMedicine.packaging_info}
                </dd>
              </div>
            </dl>
          ) : (
            <p className="text-xs text-slate-500 py-6 text-center">
              Choose an entry from the catalog list to view full packaging and
              reference metadata.
            </p>
          )}

          <div className="border-t border-slate-200 pt-3 text-[11px] text-slate-500 leading-relaxed">
            Informational catalog record only. Verify printed packaging details
            directly on your physical medicine pack; this application does not
            offer clinical or dosage advice.
          </div>
        </div>
      </div>
    </section>
  );
}
