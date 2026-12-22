import { Sparkles } from 'lucide-react'
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'

const SEVERITY = { critical: 'danger', high: 'danger', medium: 'warning', low: 'info', info: 'secondary' }
const NOTE = 'AI-generated and advisory only: verify before acting. It never blocks a deploy.'

export default function AiReviewCard({ review }) {
  if (!review) return null

  if (review.status !== 'ok') {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><Sparkles className="size-4 text-accent-foreground" /> AI review</CardTitle>
          <CardDescription>{review.status === 'skipped' ? `Skipped${review.reason ? `: ${review.reason}` : ''}.` : 'Not available for this deploy.'}</CardDescription>
        </CardHeader>
      </Card>
    )
  }

  const findings = Array.isArray(review.findings) ? review.findings : []
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <Sparkles className="size-4 text-accent-foreground" /> AI review
          <Badge variant="secondary">{review.model || 'model'}</Badge>
          {review.cached && <Badge variant="outline">cached</Badge>}
        </CardTitle>
        {review.summary && <CardDescription className="whitespace-pre-wrap">{review.summary}</CardDescription>}
      </CardHeader>
      <CardContent>
        {findings.length === 0 ? <p className="text-sm text-muted-foreground">No issues were reported.</p> : (
          <ul className="divide-y">
            {findings.map((f, i) => (
              <li key={i} className="grid gap-1.5 py-3 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={SEVERITY[String(f.severity).toLowerCase()] || 'secondary'}>{String(f.severity || 'info')}</Badge>
                  <span className="font-mono text-xs text-muted-foreground">{f.file}{f.line ? `:${f.line}` : ''}</span>
                </div>
                <p className="text-sm whitespace-pre-wrap">{f.issue}</p>
                {f.fix && <p className="text-sm whitespace-pre-wrap text-muted-foreground">Suggested fix: {f.fix}</p>}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
      <CardFooter className="text-xs text-muted-foreground">
        {review.files_reviewed != null ? `${review.files_reviewed} file(s) reviewed${review.truncated ? ' (some left out to keep it small)' : ''}. ` : ''}{NOTE}
      </CardFooter>
    </Card>
  )
}
