import { describe, expect, it } from 'vitest';
import { measureText } from '../../../../src/main/brain/understand/page-measures';

const m = (text: string) => measureText(text, { chars: 10_000 });

describe('what a page is measured for', () => {
  it('counts tool markup and raw structured data in the text', () => {
    expect(m('It starts a job.').markup).toBe(0);
    expect(
      m(
        'It starts a job.\n<function_calls><invoke name="x"><parameter name="a">1</parameter></invoke></function_calls>',
      ).markup,
    ).toBeGreaterThanOrEqual(3);
    expect(m('The result was {"status": "ok", "count": 3} and then it stopped.').markup).toBe(1);
    expect(m('It says "ready" when it is done: a plain quotation is not data.').markup).toBe(0);
  });

  it("counts sentences about the writer's own reading", () => {
    expect(m('The worker claims a job. Then it runs it.').readingSentences).toBe(0);
    expect(m('I read the queue file and found nothing else. The worker then runs the job.').readingSentences).toBe(1);
    expect(m('The code I was given stops here. The tools show no more. It runs the job.').readingSentences).toBe(2);
    expect(m('The tools could not read more of the file.').readingSentences).toBe(1);
  });

  it('counts words shaped like code: calls, camelCase, PascalCase and snake_case', () => {
    expect(m('It claims the next job and marks it done.').identifiers).toBe(0);
    expect(m('It calls claimNext() and then ClaimQueue and retry_count.').identifiers).toBe(3);
  });

  it('does not count a name the page gives inside a path or in quotation marks', () => {
    expect(m('It reads "retry_count" from the settings and the table jobs_queue holds the rows.').identifiers).toBe(1);
    expect(m('It lives in src/job_runner/claimNext.ts and in "max_attempts".').identifiers).toBe(0);
  });

  it('counts each shape once per occurrence, and says its length', () => {
    expect(m('fooBar and fooBar').identifiers).toBe(2);
    expect(measureText('x'.repeat(50), { chars: 40 }).chars).toBe(50);
    expect(measureText('x'.repeat(50), { chars: 40 }).overTarget).toBe(true);
    expect(measureText('x'.repeat(30), { chars: 40 }).overTarget).toBe(false);
  });
});
