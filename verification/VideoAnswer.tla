------------------------------ MODULE VideoAnswer ------------------------------
EXTENDS Naturals

CONSTANT Limit
VARIABLES phase, requests, counted, sent
vars == <<phase, requests, counted, sent>>

Init ==
    /\ phase = "provider"
    /\ requests = 1
    /\ counted = FALSE
    /\ sent = {}

Send(hasCount, appended) ==
    /\ phase' = "provider"
    /\ requests' = requests + 1
    /\ counted' = hasCount
    /\ sent' = sent \cup appended

Metadata ==
    /\ phase = "provider"
    /\ requests < Limit
    /\ Send(counted, {})

Read ==
    /\ phase = "provider"
    /\ requests < Limit
    /\ phase' = "decoder"
    /\ UNCHANGED <<requests, counted, sent>>

Diagnostic ==
    /\ phase = "decoder"
    /\ Send(counted, {})

Media ==
    /\ phase = "decoder"
    /\ \E kinds \in {{"frame"}, {"audio"}, {"frame", "audio"}} :
          Send(TRUE, kinds)

Answer ==
    /\ phase = "provider"
    /\ phase' = IF counted THEN "accepted" ELSE "rejected"
    /\ UNCHANGED <<requests, counted, sent>>

Reject ==
    /\ phase \in {"provider", "decoder"}
    /\ phase' = "rejected"
    /\ UNCHANGED <<requests, counted, sent>>

Done ==
    /\ phase \in {"accepted", "rejected"}
    /\ UNCHANGED vars

Next == Metadata \/ Read \/ Diagnostic \/ Media \/ Answer \/ Reject \/ Done

AnswerHasMedia == phase = "accepted" => sent # {}
RequestBound == requests \in 1..10
================================================================================
