import User from "../models/User.js";
import { randomUUID } from "crypto";
import { creditEarnedCash, TASK_POINT_VALUE_NAIRA } from "../routes/wallet.js";

export const awardTaskPoints = async (user, points, opts = {}) => {
    console.log("awardTaskPoints called");

    let userDoc = user;
    try {
        if (user && user._id) {
            userDoc = await User.findById(user._id);
        }
    } catch (err) {
        console.warn("Could not reload user in awardTaskPoints:", err);
    }

    if (!userDoc) {
        throw new Error("User not found when awarding points");
    }

    console.log("Before:", {
        points: userDoc?.points,
        creditPoints: userDoc?.creditPoints,
        rewardHistory: Array.isArray(userDoc.rewardHistory) ? userDoc.rewardHistory.length : typeof userDoc.rewardHistory
    });

    const p = Math.max(0, Number(points) || 0);

    if (!Array.isArray(userDoc.rewardHistory)) {
        const old = userDoc.rewardHistory || {};
        const migrated = [];

        (old.practiced || []).forEach(x => {
            migrated.push({
                key: x.key,
                type: "task",
                title: "",
                points: x.points,
                date: x.date
            });
        });

        (old.reading || []).forEach(x => {
            migrated.push({
                key: x.postId,
                type: "reading",
                title: "",
                points: x.points,
                date: x.date,
                referenceId: x.postId
            });
        });

        (old.bonus || []).forEach(x => {
            migrated.push({
                key: `bonus:${Date.now()}`,
                type: "bonus",
                title: x.reason,
                points: x.points,
                date: x.date,
                by: x.by
            });
        });

        (old.admin || []).forEach(x => {
            migrated.push({
                key: `admin:${Date.now()}`,
                type: "admin",
                title: x.reason,
                points: x.points,
                date: x.date,
                by: x.by
            });
        });

        (old.referrals || []).forEach(x => {
            migrated.push({
                key: `referral:${x.referredUser}`,
                type: "referral",
                title: "Referral Bonus",
                points: x.points,
                date: x.date,
                referenceId: String(x.referredUser)
            });
        });

        userDoc.rewardHistory = migrated;
        userDoc.markModified("rewardHistory");
    }

    if (opts.key || opts.referenceId) {
        const exists = (userDoc.rewardHistory || []).some(item => {
            if (opts.key && item.key && String(item.key) === String(opts.key)) return true;
            if (opts.referenceId && item.referenceId && String(item.referenceId) === String(opts.referenceId)) return true;
            return false;
        });

        if (exists) {
            console.log("Reward key/referenceId already exists in history. Skipping save.");
            return userDoc;
        }
    }

    // Split points: half to creditPoints, half to points.
    // Use integer split so total remains exactly p.
    const creditHalf = Math.floor(p / 2);
    const pointsHalf = p - creditHalf;

    userDoc.creditPoints = (userDoc.creditPoints || 0) + creditHalf;
    userDoc.points = (userDoc.points || 0) + pointsHalf;
        
    if (!Array.isArray(userDoc.rewardHistory)) {
        userDoc.rewardHistory = [];
    }

    // Include split breakdown in reward history entry for clarity
    userDoc.rewardHistory.push({
        key: opts.key || null,
        type: opts.type || "task",
        title: opts.title || "",
        points: p,
        date: new Date(),
        by: opts.by || null,
        referenceId: opts.referenceId || null,
        creditSplit: creditHalf,
        pointsSplit: pointsHalf
    });

    userDoc.markModified("rewardHistory");

    // Only the task/reward points added to User.points become withdrawable.
    // The separate creditPoints half remains platform-use-only.
    if (pointsHalf > 0 && TASK_POINT_VALUE_NAIRA > 0) {
        const cashAmount = Math.round(pointsHalf * TASK_POINT_VALUE_NAIRA * 100) / 100;
        const stableKey = opts.key || opts.referenceId || randomUUID();
        const earningReference = `TASK-POINTS-${String(userDoc._id)}-${String(stableKey)}`;

        await creditEarnedCash(
            userDoc._id,
            cashAmount,
            opts.title ? `Task reward: ${opts.title}` : "Approved task-point reward",
            earningReference,
            {
                source: "task_points",
                taskPoints: pointsHalf,
                pointValueNaira: TASK_POINT_VALUE_NAIRA,
                rewardKey: opts.key || null,
                rewardType: opts.type || "task"
            }
        );
    }

    console.log("Saving user...");
    await userDoc.save();
    console.log("Saved.");
    console.log("After:", {
        pointsAdded: pointsHalf,
        creditPointsAdded: creditHalf,
        points: userDoc.points,
        creditPoints: userDoc.creditPoints,
        rewardHistory: userDoc.rewardHistory.length
    });

    return userDoc;
};
