import { own } from '../own';
import { type Certainty, type IRNode, SEMANTIC_TYPES, type SemanticType } from './types';

/** Explicit class aliases users may write as `A:::db` or `class A queue`. */
const CLASS_ALIASES: Record<string, SemanticType> = {
  db: 'database',
  store: 'database',
  storage: 'database',
  queue: 'messagebus',
  bus: 'messagebus',
  events: 'messagebus',
  client: 'frontend',
  ui: 'frontend',
  service: 'backend',
  api: 'backend',
  infra: 'cloud',
  auth: 'security',
  thirdparty: 'external',
};

/** Architecture-beta built-in icons (plus common iconify-style names). */
const ICONS: Record<string, SemanticType> = {
  database: 'database',
  disk: 'database',
  server: 'backend',
  cloud: 'cloud',
  internet: 'external',
};

/**
 * Flowchart shapes that state a component kind on their own. Only storage
 * qualifies: a subroutine or circle means something different in a process
 * flow than in an architecture map.
 */
const SHAPES: Record<string, SemanticType> = {
  cylinder: 'database',
};

/** Ordered: the first matching rule wins. Matched against whole words. */
const KEYWORDS: [RegExp, SemanticType][] = [
  [/\b(auth\w*|iam|oauth|oidc|sso|waf|firewall|vault|kms|secrets?|identity|idp|keycloak|cognito|okta|guard|policy|login)\b/i, 'security'],
  [/\b(kafka|queues?|sqs|sns|rabbit\w*|pub\/?sub|nats|kinesis|event ?bus|eventbridge|stream\w*|topics?|broker|mq|celery|bull)\b/i, 'messagebus'],
  [/\b(db|database|postgres\w*|pg|mysql|maria\w*|mongo\w*|redis|cache|dynamo\w*|cassandra|sqlite|sql|warehouse|lake|bigquery|snowflake|s3|bucket|blob|storage|datastore|data ?store|elastic\w*|opensearch|index|store|ledger|disk)\b/i, 'database'],
  [/\b(ui|web|web ?app|frontend|browser|mobile|ios|android|app|client|spa|react|next\.?js|vue|user|users|customer|admin|portal|dashboard|console)\b/i, 'frontend'],
  [/\b(cdn|cloudfront|aws|gcp|azure|lambda|k8s|kubernetes|cluster|vpc|region|load ?balancer|lb|alb|elb|nginx|gateway|ingress|dns|edge)\b/i, 'cloud'],
  [/\b(stripe|paypal|twilio|sendgrid|github|slack|third[- ]?party|external|partner|vendor|saas|openai|anthropic|claude|llm|email|smtp|webhook)\b/i, 'external'],
  [/\b(api|apis|service|services|server|backend|worker|workers|microservices?|daemon|scheduler|cron|processor)\b/i, 'backend'],
];

export interface ClassifyInput {
  label: string;
  id: string;
  classes?: string[];
  /** Architecture icon or flowchart shape name. */
  icon?: string;
  shape?: string;
}

export interface Classification {
  type: SemanticType;
  certainty: Certainty;
}

/**
 * Decide a node's component type and how sure we are. Explicit evidence
 * (a class, an icon, a storage shape) is always shown; a keyword match is only
 * a guess, and `settleTypes` keeps guesses only in architecture-like diagrams.
 */
export function classify({ label, id, classes = [], icon, shape }: ClassifyInput): Classification {
  for (const c of classes) {
    const k = c.toLowerCase();
    if ((SEMANTIC_TYPES as readonly string[]).includes(k)) return { type: k as SemanticType, certainty: 'explicit' };
    const alias = own(CLASS_ALIASES, k);
    if (alias) return { type: alias, certainty: 'explicit' };
  }
  if (icon) {
    const k = icon.toLowerCase().split(':').pop()!;
    const byIcon = own(ICONS, k) ?? byKeyword(k);
    if (byIcon) return { type: byIcon, certainty: 'explicit' };
  }
  const byShape = shape && own(SHAPES, shape);
  if (byShape) return { type: byShape, certainty: 'explicit' };
  const guess = byKeyword(label) ?? byKeyword(id.replace(/[_-]+/g, ' '));
  return guess ? { type: guess, certainty: 'guess' } : { type: 'plain', certainty: 'none' };
}

function byKeyword(text: string): SemanticType | undefined {
  for (const [re, type] of KEYWORDS) if (re.test(text)) return type;
  return undefined;
}

/** Spread into an IRNode: the type plus how it was decided. */
export const typed = ({ type, certainty }: Classification) => ({ type, certainty });

/** Pseudo nodes that never carry a component type. */
export const STRUCTURAL = new Set(['start', 'end', 'junction', 'fork', 'note', 'text']);

/** Words that mark a failure outcome: state names in state diagrams, edge labels in flowcharts. */
export const FAILURE_WORDS = /fail|error|err\b|cancel|reject|abort|timeout|timed ?out|dead|crash|denied|invalid|expired/i;

/** Verbs that open a step of a process. Ones that are also common in component names (`Load`, `Store`, `Write DB`, `Request Queue`) are left out. */
const ACTION = 'send|submit|create|add|remove|delete|update|edit|save|get|fetch|validate|verify|confirm|approve|reject|notify|receive|pay|charge|refund|ship|sign|click|open|close|show|display|render|retry|wait|handle|parse|generate|calculate|place|choose|select|enter|redirect|register|publish|subscribe|consume|forward|redeem|cancel';
/** "Send email": the imperative, then at least a word more. */
const IMPERATIVE = new RegExp(`^(?:${ACTION})\\s+\\S`, 'i');
/** "User signs up": a subject, the third person, then at least a word more (`Web logs` is not a clause, `Admin approves` is too short to tell). */
const CLAUSE = new RegExp(`^\\S+\\s+(?:${ACTION}|log|click)(?:s|es)\\s+\\S`, 'i');
/** A last word that makes the whole label a component, whatever the first says: `Send Service`, `Update Worker`. */
const COMPONENT_HEAD = /\b(api|apis|service|services|server|servers|backend|worker|workers|gateway|balancer|proxy|broker|cluster|agent|daemon|processor|consumer|producer|handler|manager|engine)\s*$/i;

/** Does `label` describe a step rather than name a thing? */
function readsAsAction(label: string): boolean {
  const text = label.trim();
  return (IMPERATIVE.test(text) || CLAUSE.test(text)) && !COMPONENT_HEAD.test(text);
}

/**
 * Keyword guesses are only trustworthy when the diagram as a whole reads as a
 * component map: more than half of its content nodes are typed by evidence or
 * by keyword. Otherwise (a process flow such as "Christmas → Go shopping") the
 * guesses are dropped and those nodes render plain, as in Mermaid. Decisions
 * (`{Is cache warm?}`) and labels that read as actions (`Send email`) are steps
 * of a process, never components, so a keyword in one is neither kept nor counted.
 */
export function settleTypes(nodes: IRNode[]): void {
  const plain = (n: IRNode) => {
    n.type = 'plain';
    n.certainty = 'none';
  };
  const content = nodes.filter((n) => !STRUCTURAL.has(n.shape));
  for (const n of content) if (n.certainty === 'guess' && (n.shape === 'diamond' || readsAsAction(n.label))) plain(n);
  const typed = content.filter((n) => n.certainty === 'explicit' || n.certainty === 'guess').length;
  const architectural = content.length > 0 && typed * 2 > content.length;
  if (architectural) return;
  for (const n of content) if (n.certainty === 'guess') plain(n);
}
