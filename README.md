```mermaid
%%{init: {"flowchart": {"curve": "linear", "nodeSpacing": 28, "rankSpacing": 40, "padding": 14}, "themeVariables": {"fontSize": "13px", "lineColor": "#5B5B5B"}}}%%
flowchart TB
  subgraph discover["WEEKLY · SATURDAY 10AM · DISCOVER-COMPANIES"]
    direction LR
    snapshot("<b>New snapshot</b><br/><small>newest Common Crawl<br/>not searched before</small>"):::queue
    boardIds("<b>Board ids</b><br/><small>from career-page URLs<br/>11 job boards</small>"):::step
    verify("<b>Check each new board</b><br/><small>keep it if a job<br/>is in Australia</small>"):::step
    snapshot --> boardIds --> verify
  end

  subgraph sync["NIGHTLY · 3AM · DISPATCH-JOB-SYNCS, THEN SYNC-{BOARD}-JOBS"]
    direction LR
    dispatch("<b>Queue every company</b><br/><small>on its board's queue</small>"):::queue
    fetch("<b>Fetch jobs</b><br/><small>from the board's API</small>"):::step
    australian("<b>Australian jobs</b><br/><small>with an apply link</small>"):::step
    ads("<b>Fetch missing ads</b><br/><small>strip the employer's<br/>boilerplate</small>"):::step
    read("<b>Read changed ads</b><br/><small>level · pay · work mode<br/>job type · clean title</small>"):::step
    save("<b>Save changed jobs</b><br/><small>delete closed ones</small>"):::step
    dispatch --> fetch --> australian --> ads --> read --> save
  end

  subgraph afterSync["AFTER THE LAST COMPANY'S SYNC"]
    direction LR
    embedJobs("<b>embed-jobs</b><br/><small>ad · role summary · title</small>"):::queue
    cleanse("<b>cleanse-data</b><br/><small>companies failing 3 nights<br/>feedback over 90 days</small>"):::queue
    embedJobs --> cleanse
  end

  subgraph signUp["A STUDENT SIGNS UP"]
    direction LR
    signIn("<b>Sign in</b><br/><small>Google · Microsoft</small>"):::user
    upload("<b>Upload resume</b><br/><small>PDF · DOCX</small>"):::user
    parse("<b>parse-resume</b><br/><small>read the text · check it's<br/>a resume · AI fills the profile</small>"):::queue
    confirm("<b>Review and confirm</b><br/><small>roles · level<br/>education · experience</small>"):::user
    prepare("<b>prepare-matches</b><br/><small>embed role summaries<br/>titles and resume</small>"):::queue
    signIn --> upload --> parse --> confirm --> prepare
  end

  subgraph matching["MATCHING · ONE SQL STATEMENT PER STUDENT"]
    direction LR
    features("<b>Each job's features</b><br/><small>role match · title match<br/>resume fit · wrong level or stage</small>"):::step
    score("<b>Score 0-100</b><br/><small>logistic model in use</small>"):::step
    keep("<b>Yours</b><br/><small>score 30+ or top 250<br/>plus applied</small>"):::step
    features --> score --> keep
  end

  subgraph using["USING THE APP"]
    direction LR
    lists("<b>Yours · Applied</b><br/><small>the student's lists</small>"):::see
    seen("<b>Seen</b><br/><small>in the top 20</small>"):::user
    apply("<b>Apply</b><br/><small>or move back</small>"):::user
    tailor("<b>Tailor resume</b><br/><small>prompt opens<br/>ChatGPT or Claude</small>"):::user
    lists --> seen
    lists --> apply
    lists --> tailor
  end

  subgraph recalibrate["NIGHTLY · 1AM · RECALIBRATE-MATCHING"]
    direction LR
    enough("<b>Enough new applies</b><br/><small>300 from 50 students</small>"):::queue
    lessons("<b>Lessons</b><br/><small>applied GOOD<br/>seen, not applied BAD</small>"):::step
    learnWeights("<b>Learn weights</b><br/><small>on the oldest 80%<br/>each within 20% of the model</small>"):::step
    better("<b>Fewer mistakes?</b><br/><small>on the newest 20%<br/>save as the next version</small>"):::step
    enough --> lessons --> learnWeights --> better
  end

  signedOut("<b>Signed out</b><br/><small>every open job<br/>keyword search</small>"):::see

  companies[("companies")]:::step
  jobs[("jobs")]:::step
  profiles[("profiles")]:::step
  jobMatches[("job_matches")]:::step
  matchModels[("match_models")]:::step

  discover --> companies --> sync --> jobs
  sync --> afterSync --> jobs
  jobs --> signedOut
  signUp --> profiles
  jobs & profiles & matchModels --> matching --> jobMatches --> using
  using -- "seen · applied" --> jobMatches
  using -- "opened stale · applied: score again" --> matching
  jobMatches --> recalibrate --> matchModels

  classDef user fill:#EAF1FD,stroke:#8AB0EC,stroke-width:1.5px,color:#1F1F1F
  classDef queue fill:#EFECFC,stroke:#ABA0E6,stroke-width:1.5px,color:#1F1F1F
  classDef step fill:#F4F4F2,stroke:#C8C8C3,stroke-width:1.5px,color:#1F1F1F
  classDef see fill:#FDF4D3,stroke:#E7BE45,stroke-width:1.5px,color:#1F1F1F
  style discover fill:#FFFFFF,stroke:#FFFFFF,color:#8A8A8A
  style sync fill:#FFFFFF,stroke:#FFFFFF,color:#8A8A8A
  style afterSync fill:#FFFFFF,stroke:#FFFFFF,color:#8A8A8A
  style signUp fill:#FFFFFF,stroke:#FFFFFF,color:#8A8A8A
  style matching fill:#FFFFFF,stroke:#FFFFFF,color:#8A8A8A
  style using fill:#FFFFFF,stroke:#FFFFFF,color:#8A8A8A
  style recalibrate fill:#FFFFFF,stroke:#FFFFFF,color:#8A8A8A
```
