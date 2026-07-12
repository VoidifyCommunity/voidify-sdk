import cors from "cors";
import express, {
  type Express,
  type NextFunction,
  type Request,
  type Response,
} from "express";

export interface HttpLogger {
  info(bindings: Record<string, unknown>, message: string): void;
  error(bindings: Record<string, unknown>, message: string): void;
}

export function createExpressApp(logger: HttpLogger): Express {
  const app = express();
  app.use(cors());
  app.use(express.json());
  app.use((req: Request, _res: Response, next: NextFunction) => {
    logger.info({ method: req.method, path: req.path }, "HTTP request");
    next();
  });
  return app;
}

/** Install after service routes so these handlers remain the final fallback. */
export function installExpressFallbacks(
  app: Express,
  logger: HttpLogger,
): void {
  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: "Not found" });
  });

  app.use((err: Error, req: Request, res: Response, _next: NextFunction) => {
    logger.error(
      { err, method: req.method, path: req.path },
      "unhandled express error",
    );
    res.status(500).json({ error: "Internal server error" });
  });
}
