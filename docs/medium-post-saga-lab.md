# What AI Can't Teach You About Microservices (Even Though It Can Build Them For You)

Three years ago, learning a new piece of distributed systems architecture meant a predictable ritual: find the official docs, watch a four-hour course, spend a weekend fighting YAML indentation, and only then — maybe — get to the part where you actually think about the problem you set out to understand.

Last week, I described a Saga Choreography lab to an AI assistant in a couple of sentences — four Node.js services, Redpanda as the broker, OpenSearch for centralized logs — and had the entire thing running in Docker in under twenty minutes. Working code, four containers talking to each other over real events, no tutorial in sight.

If you stop the story there, it sounds like the "AI replaces the need to learn" narrative that's been repeated to death. I don't think that's what happened. I think something more interesting happened, and it's worth being precise about it, because the imprecision is what's making a lot of developers — especially the ones past the fundamentals stage, trying to break into a new domain — anxious about whether learning still means anything.

## The old ritual wasn't actually about the ritual

Here's the uncomfortable part: most of what that old ritual cost you — reading framework docs, writing Dockerfiles from scratch, debugging why your `docker-compose.yml` won't reach a healthy state — was never the *point*. It was overhead you paid to get to the point. Nobody's professional growth came from correctly indenting a YAML file. It came from the moments *after* the setup worked, when something broke in a way that forced you to understand *why* the architecture was shaped the way it was.

AI collapsed the overhead. It did not collapse the moments that mattered. And if you don't know the difference, you'll walk away from a session like mine having built nothing you actually understand — you'll have a working demo and zero intuition, which is arguably worse than not having the demo at all, because it feels like progress.

## A concrete case: the lab that didn't teach me what I expected

The premise of my lab was simple on the surface: four services — Order, Payment, Inventory, Shipping — pass a saga through each other via events, no central orchestrator. I already understood the textbook trade-off going in: Choreography avoids the single point of failure of an orchestrator, at the cost of a dual-write problem (writing to your local database and publishing the event aren't atomic).

That much I could've told you before touching a keyboard. It's not where the learning was.

The learning showed up in the two hours *after* the AI-generated stack technically "worked." Two real bugs surfaced, and neither was something you'd find by reading a blog post titled "Saga Pattern Explained":

**Bug one**: OpenSearch 2.12+ silently refuses to start without `OPENSEARCH_INITIAL_ADMIN_PASSWORD` — even when you've explicitly disabled the security plugin. The failure mode isn't obvious from the error message alone; you have to know that OpenSearch's security bootstrap runs *before* it reads your "disable security" flag.

**Bug two**, more interesting: Redpanda's REST proxy (Pandaproxy) does not auto-create topics on produce, even with `auto_create_topics_enabled=true` set at the cluster level. My `publishEvent()` calls were returning HTTP 200 — a *success* status — while silently swallowing an `UNKNOWN_TOPIC_OR_PARTITION` error buried inside the response body:

```bash
$ curl -w "\nHTTP_STATUS:%{http_code}\n" -X POST http://localhost:8082/topics/order.created \
  -H "Content-Type: application/vnd.kafka.json.v2+json" \
  -d '{"records":[{"value":{"hello":"world"}}]}'

{"offsets":[{"partition":0,"error_code":3,"offset":-1}]}
HTTP_STATUS:200
```

`error_code: 3` is Kafka's `UNKNOWN_TOPIC_OR_PARTITION` — but it's nested inside a 200 response, not surfaced as an HTTP failure. My code was checking `res.ok`, which is exactly what every tutorial tells you to do, and `res.ok` was `true`. The event was gone. No exception, no retry, no log line. The order service reported success; the payment service never even knew an order had been created.

The fix wasn't a config flag — I tried `rpk cluster config set auto_create_topics_enabled true` first, restarted the broker, and got the identical response. The actual fix was creating the topics explicitly before any service starts publishing:

```bash
$ docker compose exec redpanda rpk topic create order.created payment.processed \
    payment.failed inventory.reserved shipping.scheduled

TOPIC               STATUS
order.created       OK
payment.processed   OK
...

$ curl -w "\nHTTP_STATUS:%{http_code}\n" -X POST http://localhost:8082/topics/order.created \
  -H "Content-Type: application/vnd.kafka.json.v2+json" \
  -d '{"records":[{"value":{"hello":"world"}}]}'

{"offsets":[{"partition":0,"offset":0}]}
HTTP_STATUS:200
```

Same request, same status code, completely different meaning — the only way to tell them apart is knowing to look inside the body.

Neither of these is a "Saga Pattern" concept. They're the unglamorous, infrastructure-specific failure modes that never make it into an architecture diagram — and they're exactly the kind of thing that, in a real production incident, costs someone two hours instead of five minutes. Which, not coincidentally, is the exact question I'd already been asked in an interview: *a customer says they were charged but their order never confirmed — how do you investigate, and what would you build so the next incident takes five minutes instead of two hours?*

AI didn't hand me that debugging session pre-solved. It handed me a stack fast enough that I got to *have* that debugging session in the first place, instead of spending the same twenty minutes reading Pandaproxy's docs cover to cover looking for a "getting started" example that happened to hit the same edge case.

## The actual shift: from "acquiring information" to "verifying and interrogating it"

This is the part I think is genuinely new, not just faster. The old skill was *information retrieval*: can you find the right doc, the right Stack Overflow answer, the right course chapter. That skill is now close to worthless — not because information got harder to find, but because it got too easy to generate, including confidently wrong information.

The skill that replaced it is *verification and interrogation*. When the AI writes a consumer loop that polls a Kafka REST proxy, the question isn't "does this run?" — it's "what happens if this process dies between reading a message and committing the offset?", "why does this design commit *after* the handler resolves rather than before?", "what class of bug does that prevent, and what class of bug does it *not* prevent?" Those questions don't get asked automatically. They get asked by someone who already has enough of a mental model to know where the interesting seams are — and that mental model still has to come from you.

I came into this lab with eight years of monolith experience in payments — 3D Secure, refund engines, acquirer integrations — and zero hands-on microservices production time. The thing that let me ask the right questions wasn't the AI. It was a completely unrelated pattern I already had: in my day job, every synchronous HTTP call in a payment flow carries a correlation ID that lets me reconstruct the full trace in our logs later. The moment I recognized that a Saga's `trace_id` is *the exact same concept*, just carried over an asynchronous transport instead of a header on a synchronous call, the whole architecture stopped being abstract. That recognition is not something you can prompt into existence. It comes from having done something adjacent for real, under pressure, enough times that the pattern is load-bearing in your head.

## So what does "studying" mean now?

I'd put it like this: the ritual changed, the requirement didn't.

- You no longer need to spend a weekend reading docs to get a working environment. You do still need to spend the time *after* it works, deliberately breaking it, to find out what "working" was actually hiding.
- You no longer need to memorize API syntax. You do still need enough of a mental model to notice when a 200 status code is lying to you.
- You no longer need a course to hand you a starting point. You do still need your own prior experience — even from a completely different stack — to know which questions are worth asking once you have one.

The failure mode I'd watch for, especially if you're mid-career and using AI to break into a new domain, isn't "I used AI so I didn't really learn it." It's quieter than that: it's stopping the moment the demo runs, because the demo running *feels* like the finish line the old ritual used to require. It was never the finish line. It was always just the part that used to take longest to get through.

The two bugs in my lab took less time to fix than they would have taken to *read about* five years ago. But they're the only two hours of the whole exercise I'd say I actually learned something in.
