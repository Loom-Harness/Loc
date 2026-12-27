# Serious open bugs until v1 (BUGLIST)

State of 27 December, about 17:55 UTC, main 85847bfbf1. Criteria: HANDOVER-BUG9.md on claude/bug9-handover.

| Class | Issues |
|---|---|
| on main, still open (needs a pinning test) |  |
| landed with train 10, checked | all closed; 8762 reopened |
| in train 11 (planned) | 8852 8891 8894 8895 8898 8920 8921 8922 8816 8815 8831 8830 8774 8835 8773 8841 8863 8869 8901 8899 8914 8915 8900 8793 8345 8712 8770 8554 8908 8834 5966 8939 8931 8933 8728 8956 |
| in train R or the one after it | 8905 8865 8733 8783 8866 |
| in V13 (incl. waiting members) | 8879 8848 8811 8750 8821 8797 4707 |
| fix on a branch, in no train | 8919 8926 8927 8884 8886 8907 8909 8925 8713 8963 8965 8942 8616 |
| claimed, no fix pushed | 8300 8878 8862 8902 8928 8930 8670 8929 8906 8870 8893 8916 8065 8935 8936 8937 8940 8943 8944 8945 8948 8762 8954 8966 8967 8968 8969 8974 8976 8977 |
| unheld |  |

Holders set by the coordinator on 27 December: 8929 EVT2; 8906 ARCH1; 8870 BUG15; 8893 LEAK1; 8916 8065 TOOL1; 8935 8936 WEB1.
Later holders: 8942 LANG1; 8616 LANG1; 8944 8945 UI1; 8948 BUG15; 8937 UI1; 8939 BUGX; 8940 BUG15; 8943 claimed on claude/workflow-start-once.
claude/bugx-group12 @edf1909cec is held by ARCH1 for train 11 (BUGX closed).
8956: claude/tool1-playground-e2e @f72915ff05, handed to FIX2 (train number not confirmed). 8957 (speed), 8958, 7098, 8962 are not counted.
8713: ARCHA2, planned for train 12.
To do when train 10 lands on main: tell ARCHA2 (session_01EvP37HDTH8ByrxZt8QgRjZ, #8713); behaviour-check train 10 fixes.
Train 10 (#8952) checked on 385be40738: 43 hold, 8762 and 8842 (not serious) reopened, both TOOL1. 8954 BUG15; 8963 8965 TOOL1.
8713 waits for train R (#8959), not only train 10; ARCHA2 merges then. Tell ARCHA2 when R lands.
8963 8965: handed to the next train. 8966 8976 LANG1; 8967 8968 8969 8977 TOOL1; 8974 WEB1. 8972 waits for the owner.
8942 8616: claude/lang1-derived-follow @8529caed94, handed to FIX2.
