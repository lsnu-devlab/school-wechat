/// <reference path="./types/index.d.ts" />

interface IAppOption {
  globalData: {
    bookingToChange?: string,
    windowToChange?: string,
    /** 补考入口带来的成绩记录 id；离开补测流程时清空 */
    retestReportId?: string,
    userInfo?: WechatMiniprogram.UserInfo,
  }
  userInfoReadyCallback?: WechatMiniprogram.GetUserInfoSuccessCallback,
}
