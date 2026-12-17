```mermaid
flowchart TB
  subgraph discover["Weekly · Saturday 10am · discover-companies"]
    direction LR
    snapshot["Newest Common Crawl snapshot<br/>not searched before"] --> boardIds["Board ids from career-page URLs<br/>11 job boards"] --> verify["Fetch each new board's jobs<br/>keep it if one is in Australia"]
  end

  subgraph sync["Nightly · 3am · dispatch-job-syncs, then sync-{board}-jobs"]
    direction LR
    dispatch["Queue every company<br/>on its board's queue"] --> fetch["Fetch the company's jobs<br/>from its board's API"] --> australian["Keep Australian jobs<br/>with an apply link"] --> ads["Fetch missing ads<br/>strip the employer's boilerplate"] --> read["Read each changed ad<br/>level · pay · work mode · job type · clean title"] --> save["Save changed jobs<br/>delete closed ones"]
  end

  subgraph afterSync["After the last company's sync"]
    direction LR
    embedJobs["embed-jobs<br/>ad · role summary · title"] --> cleanse["cleanse-data<br/>companies failing 3 nights · feedback over 90 days"]
  end

  subgraph signUp["A student signs up"]
    direction LR
    signIn["Sign in<br/>Google · Microsoft"] --> upload["Upload resume<br/>PDF · DOCX"] --> parse["parse-resume<br/>read the text · check it's a resume<br/>AI fills in the profile"] --> confirm["Review and confirm<br/>roles · level · education · experience"] --> prepare["prepare-matches<br/>embed role summaries, titles and resume"]
  end

  subgraph matching["Matching · one SQL statement per student"]
    direction LR
    features["Each job's features<br/>role match · title match<br/>resume fit · wrong level or stage"] --> score["Score 0-100<br/>logistic model in use"] --> keep["Yours<br/>score 30+ or top 250, plus applied"]
  end

  subgraph using["Using the app"]
    direction LR
    lists["Yours · Applied"] --> seen["Seen<br/>in the top 20"]
    lists --> apply["Apply<br/>or move back"]
    lists --> tailor["Tailor resume<br/>prompt opens ChatGPT or Claude"]
  end

  subgraph recalibrate["Nightly · 1am · recalibrate-matching"]
    direction LR
    enough["300 new applies<br/>from 50 students"] --> lessons["Lessons<br/>applied GOOD · seen, not applied BAD"] --> learnWeights["Learn weights on the oldest 80%<br/>each within 20% of the model in use"] --> better["Fewer mistakes on the newest 20%?<br/>save it as the next version"]
  end

  signedOut["Signed out<br/>every open job · keyword search"]

  companies[("companies")]
  jobs[("jobs")]
  profiles[("profiles")]
  jobMatches[("job_matches")]
  matchModels[("match_models")]

  discover --> companies --> sync --> jobs
  sync --> afterSync --> jobs
  jobs --> signedOut
  signUp --> profiles
  jobs & profiles & matchModels --> matching --> jobMatches --> using
  using -- "seen · applied" --> jobMatches
  using -- "opened stale · applied: score again" --> matching
  jobMatches --> recalibrate --> matchModels
```
