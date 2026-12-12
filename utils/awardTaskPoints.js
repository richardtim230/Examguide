import User from "../models/User.js";
import { randomUUID } from "crypto";
import { creditEarnedCash, TASK_POINT_VALUE_NAIRA } from "../routes/wallet.js";
import { sendNotificationToUser } from "../services/notificationService.js";

export const awardTaskPoints = async (user, points, opts = {}) => {
    const userId = user?._id || user;
    if (!userId) throw new Error("User not found when awarding points");

    const p = Math.max(0, Math.floor(Number(points) || 0));
    if (!p) return await User.findById(userId);

    // Migrate legacy reward-history objects before applying the atomic update.
    let current = await User.findById(userId);
    if (!current) throw new Error("User not found when awarding points");
    if (!Array.isArray(current.rewardHistory)) {
        const old = current.rewardHistory || {};
        const migrated = [];
        (old.practiced || []).forEach(x => migrated.push({ key: x.key, type: "task", title: "", points: x.points, date: x.date }));
        (old.reading || []).forEach(x => migrated.push({ key: x.postId || x.key, type: "reading", title: "", points: x.points, date: x.date, referenceId: x.postId }));
        (old.bonus || []).forEach(x => migrated.push({ key: `legacy:bonus:${x._id || randomUUID()}`, type: "bonus", title: x.reason || "", points: x.points, date: x.date, by: x.by }));
        (old.admin || []).forEach(x => migrated.push({ key: `legacy:admin:${x._id || randomUUID()}`, type: "admin", title: x.reason || "", points: x.points, date: x.date, by: x.by }));
        (old.referrals || []).forEach(x => migrated.push({ key: `referral:${x.referredUser}`, type: "referral", title: "Referral Bonus", points: x.points, date: x.date, referenceId: String(x.referredUser) }));
        current.rewardHistory = migrated;
        current.markModified("rewardHistory");
        await current.save();
    }

    const key = opts.key ? String(opts.key) : null;
    const referenceId = opts.referenceId ? String(opts.referenceId) : null;
    const duplicateFilter = [];
    if (key) duplicateFilter.push({ "rewardHistory.key": key });
    if (referenceId) duplicateFilter.push({ "rewardHistory.referenceId": referenceId });

    const creditHalf = Math.floor(p / 2);
    const pointsHalf = p - creditHalf;
    const entry = {
        key,
        type: opts.type || "task",
        title: opts.title || "",
        points: p,
        date: new Date(),
        by: opts.by || null,
        referenceId
    };

    const filter = { _id: userId };
    if (duplicateFilter.length) filter.$nor = duplicateFilter;

    const updatedUser = await User.findOneAndUpdate(
        filter,
        {
            $inc: { creditPoints: creditHalf, points: pointsHalf },
            $push: { rewardHistory: entry }
        },
        { new: true, runValidators: true }
    );

    // A missing result means another request already committed this reward.
    if (!updatedUser) return await User.findById(userId);

    // Wallet credits use the same stable reference, so retries cannot credit twice.
    if (pointsHalf > 0 && TASK_POINT_VALUE_NAIRA > 0) {
        const cashAmount = Math.round(pointsHalf * TASK_POINT_VALUE_NAIRA * 100) / 100;
        const stableKey = key || referenceId || randomUUID();
        const earningReference = `TASK-POINTS-${String(userId)}-${stableKey}`;
        await creditEarnedCash(userId, cashAmount,
            opts.title ? `Task reward: ${opts.title}` : "Approved task-point reward",
            earningReference,
            { source: "task_points", taskPoints: pointsHalf, pointValueNaira: TASK_POINT_VALUE_NAIRA, rewardKey: key, rewardType: opts.type || "task" }
        );
    }

    // Notify only after the reward has been committed. Duplicate reward attempts
    // return above and therefore cannot generate another push notification.
    try {
        const creditedPoints = creditHalf;
        const earnedPoints = pointsHalf;
        await sendNotificationToUser(userId, {
            title: opts.title || "You received a reward",
            message: `${p.toLocaleString("en-NG")} reward points have been added to your account.`,
            type: "task_reward",
            url: "/dashboard.html",
            data: {
                rewardKey: key,
                referenceId,
                rewardType: opts.type || "task",
                totalPoints: p,
                creditPointsAdded: creditedPoints,
                pointsAdded: earnedPoints
            }
        });
    } catch (pushError) {
        console.error("[Rewards][Push] Task reward notification failed:", pushError);
    }

    return updatedUser;
};
