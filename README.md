# Find Jobs

**One big list of computer jobs at new companies.** See it at
[jobs.ypatodkar.com](https://jobs.ypatodkar.com).

## What is it?

New companies (startups) get money from **investors**. Many investors keep a page that
lists the jobs at the companies they gave money to. Some companies also put their jobs
on their own job page.

There are a lot of these pages. Looking at all of them takes forever.

So Find Jobs has a **robot**. Two times every day, the robot:

1. visits all the job pages,
2. keeps only the computer jobs, in 19 big US cities or working from home,
3. takes out the copies, so each job is there just once,
4. puts them all in **one list** on the website.

```mermaid
flowchart LR
  A[Investors' job pages] --> R[The robot]
  B[Companies' job pages] --> R
  R -->|keeps the computer jobs| L[One big list]
  L --> W[The website]
```

There is a whole second list for jobs in **India** too. [Read about it below](#what-about-india).

## What about India?

🇮🇳 India has its own list: [jobs.ypatodkar.com/in](https://jobs.ypatodkar.com/in).

The robot fills it from three places:

1. **The same companies as the US list.** Many of them have jobs in India too.
2. **Indian investors' job pages.** Two of them keep one: Peak XV and 3one4.
3. **Indian investors' lists of companies.** Most Indian investors don't keep a job page.
   So the robot reads 41 of their company lists, then visits each company's own job
   page, one by one.

It keeps computer jobs in 8 big cities: Bengaluru, Delhi NCR, Hyderabad, Mumbai, Pune,
Chennai, Kolkata and Ahmedabad. It keeps jobs where you work from home in India too. Jobs in
any other Indian city go under "Other India", so none get lost.

A job that is open in both the US and India shows up in both lists.

The India list has two small differences:

- You can pick where the company is from: India, the US, or somewhere else.
- There is no pay filter yet, because it only works with US dollars.

**Which list do I see first?** A flag switch at the top of the site moves you between
the US and India. The site remembers your pick. On your very first visit, if your
computer's clock is set to India's time, you start on the India list.

## What can I do on the website?

- **Look** through every job, or see them grouped by company.
- **Pick** what you want: a city, the kind of job, pay, and more.
- **Share** what you picked. The link keeps your choices.
- **Sign in** (only if you want) to save jobs and see which ones you already opened.
- **Check your resume** against a job to see how well you fit.

## Try it on your computer

You need [Node.js](https://nodejs.org) version 22. Run these in the project folder.

### The quick way: pretend jobs, ready in a minute

```bash
npm ci --prefix web                    # get the website's parts
npm run dev --prefix web               # start the website
```

Then, in a second window:

```bash
node scripts/dev-server.js --sample    # hand it a box of pretend jobs
```

Now open <http://localhost:5173>. 🎉 The page changes as soon as you save a file.

Every company and job in the box is made up (their websites end in `.example`). The robot
never has to run, so this is the best way to work on the website.

### The real way: real jobs

```bash
node scraper/scrape.js                 # the robot fetches real jobs (slow, needs the internet)
node scripts/dev-server.js             # hand them to the website
```

and start the website in a second window as above.

Good to know:

- Without a `TYPESAFE_API_KEY` in `.env`, the robot cannot sort jobs, so a few
  non-computer jobs stay in the list. Everything else works.
- Sign-in and resume checks are off until you run `npm ci --prefix aws/lambda` and set
  up a local Postgres database (`findjobs_dev`) and a `GOOGLE_CLIENT_ID`. You can skip them.
- A copy running on your computer never sends clicks, likes or feedback to the real site.
- After `npm run build --prefix web`, `node scripts/dev-server.js` on its own shows the
  built site at <http://localhost:4173>, which looks just like the real one.

## What is in each folder?

| Folder | What it holds |
|---|---|
| `web/` | The website you see. |
| `scraper/` | The robot that fetches and sorts jobs. |
| `shared/` | Code the robot, the website and the server all use. |
| `aws/` | The server for sign-in, saved jobs and resume checks, and its database. |
| `deploy/` | A small helper that sends website requests to that server. |
| `scripts/` | Handy tools: build the site, run the server on your computer, and more. |
| `config/` | The starting list of companies. |
| `test/` | Checks that make sure nothing is broken. |
| `docs/` | Longer guides. |

## Want to help?

Yes, please! 💛

1. Read [CONTRIBUTING.md](CONTRIBUTING.md). It shows how to set up and check your work.
2. Pick an issue marked
   [good first issue](https://github.com/ypatodkar/find-jobs/labels/good%20first%20issue).
   These are small and friendly to start with.
3. Found a bug, or know a company or investor we are missing?
   [Open an issue](https://github.com/ypatodkar/find-jobs/issues/new).

## Learn more

- [How it works](docs/how-it-works.md): every folder, every page, and exactly how the
  robot finds, refreshes and sorts jobs.
- [Operating the live site](docs/operations.md): refreshing the jobs, deploying, and
  releasing the server.
- [Change log](docs/CHANGES.md).

## License

[MIT](LICENSE): you can use, change and share this code freely.
