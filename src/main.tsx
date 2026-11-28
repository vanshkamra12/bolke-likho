import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";

// No StrictMode: it would mount the exam twice in development and open the mic twice.
createRoot(document.getElementById("root")!).render(<App />);
