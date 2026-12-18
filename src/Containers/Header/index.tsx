import React, { useEffect, useLayoutEffect, useState } from "react";
import { useLocation } from 'react-router-dom';
import { useIonRouter, isPlatform, IonMenuButton } from "@ionic/react";

import { UseModal } from "../../Hooks/UseModal";

//It import svg icons library
import * as Icons from "../../Assets/SvgIconLibrary";
import SWText from "../../Assets/Images/wallet_new_text.png";
import { useLightningPubLogo, LIGHTNING_PUB_WORDMARK_HEIGHT } from "@/Assets/Images/lightning-pub";
import { MenuList } from "../../Components/Modals/MenuList";
import { useSelector } from "../../State/store/store";

export const Header = () => {
	const location = useLocation();
	const router = useIonRouter();

	const isNopeUp: boolean = location.pathname === "/";
	const isLoader: boolean = location.pathname === "/loader";
	const isscan: boolean = location.pathname === "/scan";
	const isreceive: boolean = location.pathname === "/receive";

	const [badge, setBadge] = useState(false);
	const [logoClickCounter, setLogoClickCounter] = useState(0);
	const notifications = useSelector(({ notify }) => notify);

	const getNotifyBadge = () => {
		if (notifications && notifications.notifications.length) {
			setBadge(notifications.notifications[notifications.notifications.length - 1].date > notifications.checkTime)
		}
	}
	useEffect(() => {
		getNotifyBadge();
	}, [notifications])
	useEffect(() => {
		getNotifyBadge();
	}, []);


	useEffect(() => {
		let singleClickTimer: NodeJS.Timeout;
		let tripeClickTimer: NodeJS.Timeout;
		if (logoClickCounter === 1) {
			singleClickTimer = setTimeout(() => {
				if (location.pathname.startsWith("/dashboard")) {
					router.push("/dashboard");
				} else {
					router.push("/");
				}
				setLogoClickCounter(0);
			}, 500);
		} else {
			if (logoClickCounter === 3) {
				router.push("/dashboard");
			}
			tripeClickTimer = setTimeout(() => {
				setLogoClickCounter(0);
			}, 500);
		}
		return () => {
			clearTimeout(singleClickTimer)
			clearTimeout(tripeClickTimer);
		};
	}, [logoClickCounter, router]);

	useEffect(() => {
		if (isPlatform('ios')) {
			setTimeout(() => {
				var header = document.querySelector('.Header') as HTMLElement;
				if (window.location.href.indexOf('http://') === 0 || window.location.href.indexOf('https://') === 0) {
					if (header) {
						return header.style.marginTop = '0';
					}
				} else {
					if (header) {
						return header.style.marginTop = '5vh';
					}
				}
			}, 30)
		}
	}, []);


	return (
		<div className="Header">
			{(isNopeUp || isLoader) ? (
				<React.Fragment>
					<button className="Header_logo_1" onClick={() => setLogoClickCounter(prev => prev + 1)}>
						{Icons.Logo()}
					</button>
					<div className="Header_text">
						<img src={SWText} width="330px" alt="" />
					</div>
				</React.Fragment>
			) : (
				isscan ? (
					<></>
				) : (
					isreceive ? (
						<React.Fragment>
							<button className="Header_logo_2" onClick={() => setLogoClickCounter(prev => prev + 1)}>
								{Icons.Logo()}
							</button>
							<div onClick={() => { router.push("/home") }} className="Header_menu">
								{Icons.closeIcon()}
							</div>
						</React.Fragment>
					) : (
						<React.Fragment>
							<button className="Header_logo_2" onClick={() => setLogoClickCounter(prev => prev + 1)}>
								{Icons.Logo()}
							</button>

							<IonMenuButton color="primary" className="Header_menu" />

							<button className="Header_notify" onClick={() => {
								router.push('/notify')
							}}>
								{Icons.notification()}
								{badge ? Icons.oval() : ''}
							</button>
						</React.Fragment>
					)
				)
			)}
		</div>
	)
}

export const PubHeader = () => {
	const location = useLocation();
	const router = useIonRouter();
	const pubLogoSrc = useLightningPubLogo("full");

	const isNopeUp: boolean = location.pathname === "/";
	const isLoader: boolean = location.pathname === "/loader";
	const isscan: boolean = location.pathname === "/scan";
	const isreceive: boolean = location.pathname === "/receive";

	const [badge, setBadge] = useState(false);
	const [logoClickCounter, setLogoClickCounter] = useState(0);
	const notifications = useSelector(({ notify }) => notify);

	const { isShown, toggle } = UseModal();

	const getNotifyBadge = () => {
		if (notifications && notifications.notifications.length) {
			setBadge(notifications.notifications[notifications.notifications.length - 1].date > notifications.checkTime)
		}
	}
	useEffect(() => {
		getNotifyBadge();
	}, [notifications])
	useEffect(() => {
		getNotifyBadge();
	}, []);
	useEffect(() => {
		let singleClickTimer: NodeJS.Timeout;
		let tripeClickTimer: NodeJS.Timeout;
		if (logoClickCounter === 1) {
			singleClickTimer = setTimeout(() => {
				router.push("/");
				setLogoClickCounter(0);
			}, 500);
		} else {
			if (logoClickCounter === 3) {
				router.push("/dashboard");
			}
			tripeClickTimer = setTimeout(() => {
				setLogoClickCounter(0);
			}, 500);
		}
		return () => {
			clearTimeout(singleClickTimer)
			clearTimeout(tripeClickTimer);
		};
	}, [logoClickCounter, router, location.pathname]);

	useEffect(() => {
		if (isPlatform('ios')) {
			setTimeout(() => {
				var header = document.querySelector('.Header') as HTMLElement;
				if (header) {
					header.style.marginTop = '5vh';
				}
			}, 30)
		}
	}, []);

	const content = <React.Fragment>
		<div className="Header_modal">
			<div className="Header_modal_close" onClick={() => toggle()}>
				{Icons.MenuBack()}
			</div>
			<div className="Header_modal_content">
				<div className="Header_modal_content_item" onClick={() => {
					router.push("/automation");
					toggle();
				}}>
					<div className="Header_modal_content_item_img">
						{Icons.Automation()}
					</div>
					<div className="Header_modal_content_item_text">Automation</div>
				</div>
				<div className="Header_modal_content_item" onClick={() => {
					router.push("/contacts");
					toggle();
				}}>
					<div className="Header_modal_content_item_img">
						{Icons.Contacts()}
					</div>
					<div className="Header_modal_content_item_text">Address Book</div>
				</div>
				<div className="Header_modal_content_item" onClick={() => {
					router.push("/prefs");
					toggle();
				}}>
					<div className="Header_modal_content_item_img">
						{Icons.Setting()}
					</div>
					<div className="Header_modal_content_item_text">Preferences</div>
				</div>
				<div className="Header_modal_content_item" onClick={() => {
					router.push("/sources");
					toggle();
				}}>
					<div className="Header_modal_content_item_img">
						{Icons.SourceIcon()}
					</div>
					<div className="Header_modal_content_item_text">Node Connections</div>
				</div>
				<div className="Header_modal_content_item">
					<hr />
				</div>
				{/*         <div className="Header_modal_content_item" onClick={() => {
          router.push("/sources");
          toggle();
        }}>
          <div className="Header_modal_content_item_img">
            {Icons.BuyCryptoIcon()}
          </div>
          <div className="Header_modal_content_item_text">Buy Bitcoin</div>
        </div> */}
				<div className="Header_modal_content_item" onClick={() => {
					window.open('https://docs.shock.network/', '_blank');
					toggle();
				}}>
					<div className="Header_modal_content_item_img" onClick={() => {
						window.location.href = 'https://docs.shock.network/';
					}}>
						{Icons.HelpAbout()}
					</div>
					<div className="Header_modal_content_item_text">Help/About</div>
				</div>
			</div>
		</div>
	</React.Fragment>;

	return (
		<div className="Header pub_header">
			<button className="Header_logo_2" onClick={() => setLogoClickCounter(prev => prev + 1)}>
				<img src={pubLogoSrc} alt="Lightning.pub" style={{ display: "block", height: LIGHTNING_PUB_WORDMARK_HEIGHT.nav, width: "auto" }} />
			</button>
			<button className="Header_menu" onClick={() => {
				router.push("#");
				toggle();
			}}>
				{Icons.pubNavMenu()}
			</button>
			<MenuList isShown={isShown} hide={toggle} modalContent={content} headerText="Add Source" />
		</div>
	)
}
