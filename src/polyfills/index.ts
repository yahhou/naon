// Small compatibility shims that must evaluate before any application or
// dependency code (pdfjs-dist in particular) runs. Imported for side effects
// from src/main.tsx and from the bundled PDF worker.
import './iterator';
import './promises';
